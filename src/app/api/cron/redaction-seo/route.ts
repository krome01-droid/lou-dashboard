import {
  listAllPosts,
  createPost,
  uploadMedia,
  findOrCreateCategory,
  type WPPost,
} from "@/lib/wordpress/client"
import {
  requestArticle,
  requestImage,
  attendreImage,
  fetchCatalogue,
  formatArticle,
  isCromeConfigured,
  maillerArticle,
  type ArticleRedige,
  type CandidatLien,
} from "@/lib/crome/client"
import { statutDePublication } from "@/lib/seo/validation"
import { classerArticle } from "@/lib/wordpress/rubriques"
import { getTopKeywords } from "@/lib/google/search-console"
import { couvertPar, type ArticleConnu } from "@/lib/seo/couverture"
import { query, execute } from "@/lib/db/connection"

// Rédaction d'un article SEO/GEO, puis dépôt sur autoecolemagazine.fr.
//
// Jumelle de la tâche du même nom chez ANGÈLE, et volontairement construite à
// l'identique : CROME OS rédige (règles SEO/GEO, profil éditorial de la marque,
// clé Anthropic) et rend un verdict ; LOU dépose sur WordPress avec ses propres
// identifiants. Le hub n'a aucun accès au site.
//
// Ce que le hub sait de cette marque et que LOU n'a pas à répéter : c'est un
// MÉDIA, pas une auto-école. Le ton est journalistique, jamais promotionnel, et
// le profil éditorial du hub interdit de se présenter comme une auto-école ou de
// promettre un résultat à l'examen. Écrire ces règles ici aussi créerait deux
// vérités qui divergeraient à la première correction.
//
// ── La publication directe, et sa seule exception ────────────────────────────
// Les articles partent publiés. Le hub retient l'article — et lui seul — quand
// le rédacteur a signalé une affirmation « bloquante » (montant, délai, texte de
// loi, éligibilité) ou trop de points mineurs. Dans ce cas il est déposé en
// brouillon, et c'est le HUB qui alerte par Telegram : LOU n'a pas de canal à
// elle (ses envois passent par GoHighLevel, destinés aux abonnés, pas à Armel).

/** Longueur visée. En deçà, un article se fait mal citer ; au-delà, il se dilue. */
const LONGUEUR = 1300

/**
 * La rubrique est choisie par les règles de `lib/wordpress/rubriques.ts`, à
 * partir du titre et du slug de l'article. Verser toute la production dans
 * « Actualités » rendait la navigation par rubrique illisible : un article sur
 * le CPF et un sur les ZFE n'ont pas le même lecteur. « Actualités » reste le
 * défaut quand rien de plus précis ne ressort.
 */

/**
 * Au-delà, une idée de veille n'est plus une actualité : la publier la
 * présenterait comme neuve. À raison de ~6 idées produites par jour pour une
 * seule consommée, le stock grossit vite — sans cette borne, la rédaction
 * quotidienne finirait par puiser dans des nouvelles de plusieurs semaines.
 * Aucune idée fraîche disponible ? La Search Console reprend la main.
 */
const FRAICHEUR_JOURS = 7

/**
 * Nombre d'idées de veille examinées pour en retenir une. Les « high » passent
 * devant les « medium », et à priorité égale la plus récente gagne.
 */
const IDEES_EXAMINEES = 20

interface IdeeVeille {
  id: number
  titre: string
  angle: string
  sourcePrimaire: string | null
  priorite: string
}

/** L'angle est le premier paragraphe, entre l'en-tête et la rubrique suivante. */
function extraireAngle(markdown: string): string {
  const apres = markdown.replace(/^\s*\*\*[^*]*\*\*\s*/, "")
  const fin = apres.search(/\n\s*\*\*/)
  return (fin === -1 ? apres : apres.slice(0, fin)).trim()
}

function metaObjet(v: unknown): Record<string, unknown> {
  if (!v) return {}
  if (typeof v === "object") return v as Record<string, unknown>
  try {
    return JSON.parse(String(v)) as Record<string, unknown>
  } catch {
    return {}
  }
}

/**
 * La prochaine idée de veille non encore traitée.
 *
 * Le marquage passe par `meta_json` et NON par `status` : cette colonne est un
 * ENUM('draft','review','published','scheduled','failed') et une valeur hors
 * liste serait refusée — ou vidée en silence hors mode strict. Même piège que
 * les CHECK de la table sociale de STAN.
 */
async function prochaineIdeeVeille(): Promise<IdeeVeille | null> {
  let lignes: { id: number; title: string; content_markdown: string; meta_json: unknown }[]
  try {
    lignes = await query(
      `SELECT id, title, content_markdown, meta_json
       FROM wp_lou_content_log
       WHERE created_by = 'lou-veille'
         AND JSON_EXTRACT(meta_json, '$.traite_le') IS NULL
         AND created_at >= DATE_SUB(NOW(), INTERVAL ${FRAICHEUR_JOURS} DAY)
       ORDER BY created_at DESC
       LIMIT ${IDEES_EXAMINEES}`,
    )
  } catch (e) {
    console.warn(
      "[cron/redaction-seo] veille illisible:",
      e instanceof Error ? e.message.slice(0, 200) : e,
    )
    return null
  }

  const rang = (p: string) => (p === "high" ? 0 : p === "medium" ? 1 : 2)
  const idees = lignes.map((l) => {
    const meta = metaObjet(l.meta_json)
    return {
      id: Number(l.id),
      titre: l.title,
      angle: extraireAngle(l.content_markdown ?? ""),
      sourcePrimaire: (meta.source_primaire as string) ?? null,
      priorite: (meta.priority as string) ?? "low",
    }
  })
  // `sort` est stable : à priorité égale, l'ordre par date reste celui du SELECT.
  idees.sort((a, b) => rang(a.priorite) - rang(b.priorite))
  return idees.find((i) => i.angle.length > 0) ?? null
}

/** Marque l'idée comme traitée. Appelé APRÈS le dépôt : un échec doit pouvoir rejouer. */
async function marquerIdeeTraitee(id: number): Promise<void> {
  try {
    await execute(
      `UPDATE wp_lou_content_log
       SET meta_json = JSON_SET(COALESCE(meta_json, '{}'), '$.traite_le', ?)
       WHERE id = ?`,
      [new Date().toISOString(), id],
    )
  } catch (e) {
    // Non bloquant, mais bruyant : sans ce marquage la même idée reviendra au
    // prochain passage, et l'article serait écrit deux fois.
    console.error(
      "[cron/redaction-seo] marquage de l'idée de veille échoué:",
      e instanceof Error ? e.message.slice(0, 200) : e,
    )
  }
}

/**
 * La consigne qui accompagne une idée de veille.
 *
 * Le hub n'a AUCUN accès au web : il ne peut pas lire l'article de presse d'où
 * vient le signal, et l'événement est postérieur à ce qu'il connaît. Lui donner
 * un titre d'actualité sans garde-fou, c'est lui demander d'inventer la date
 * d'entrée en vigueur, le montant et le numéro du texte.
 */
function consigneVeille(i: IdeeVeille): string {
  return [
    "Cet article part d'un SIGNAL DE VEILLE, et non d'une source que tu aurais lue : tu n'as aucun accès au web, et l'événement est vraisemblablement postérieur à ce que tu connais.",
    "",
    `Titre de presse repéré : ${i.titre}`,
    `Angle proposé par la veille : ${i.angle}`,
    i.sourcePrimaire ? `Source primaire que le lecteur devra consulter : ${i.sourcePrimaire}` : "",
    "",
    "N'affirme AUCUN détail de cet événement qui ne figure pas ci-dessus : ni date d'entrée en vigueur, ni montant, ni numéro ou intitulé de texte, ni chiffre. Traite le sujet de fond que ce signal ouvre — l'état du droit, ce qui est stable, ce que le lecteur doit vérifier lui-même et où. Toute affirmation engageante que tu conserverais malgré tout doit partir dans « verifications ».",
  ]
    .filter(Boolean)
    .join("\n")
}

/**
 * La zone où un mot-clé mérite un article : le site apparaît déjà dessus mais
 * hors des premiers résultats. Écrire sur une requête où l'on est 15e rapporte
 * davantage qu'inventer un sujet sur lequel on n'existe pas.
 */
const POSITION_MIN = 6
const POSITION_MAX = 40
/** En dessous, l'échantillon est trop petit pour dire quoi que ce soit. */
const IMPRESSIONS_MIN = 25

function echapper(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** Retire les balises d'un titre WordPress rendu, entités comprises. */
function texteNu(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&#0?39;|&rsquo;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .trim()
}

/**
 * Les pages publiées du site, dans la forme que le hub de maillage attend.
 * Les brouillons en sont exclus : un lien vers une page qui n'existe pas
 * encore publiquement est un lien mort.
 */
function candidatsMaillage(posts: WPPost[]): CandidatLien[] {
  return posts
    .filter((p) => p.status === "publish" && p.link)
    .map((p) => ({
      url: p.link,
      titre: texteNu(p.title.rendered),
      resume: texteNu(p.excerpt?.rendered ?? "").slice(0, 300) || undefined,
      type: "article",
    }))
}

/**
 * Assemble le HTML déposé dans WordPress.
 *
 * L'ordre n'est pas cosmétique : la réponse directe est en tête parce que c'est
 * le passage qu'un moteur de réponse lèvera tel quel. Placée après le chapô,
 * elle perdrait cette fonction.
 */
function assembler(a: ArticleRedige, jsonld: unknown[]): string {
  const morceaux: string[] = [
    `<p class="reponse-directe"><strong>${echapper(a.reponse_directe)}</strong></p>`,
    `<p>${echapper(a.chapo)}</p>`,
    a.corps_html,
  ]

  if (a.points_cles?.length) {
    morceaux.push(
      "<h2>À retenir</h2>",
      `<ul>${a.points_cles.map((p) => `<li>${echapper(p)}</li>`).join("")}</ul>`,
    )
  }

  if (a.faq?.length) {
    morceaux.push("<h2>Questions fréquentes</h2>")
    for (const q of a.faq) {
      morceaux.push(`<h3>${echapper(q.question)}</h3>`, `<p>${echapper(q.reponse)}</p>`)
    }
  }

  if (jsonld?.length) {
    // `<` échappé : sans cela, un `</script>` présent dans une réponse de FAQ
    // fermerait la balise et laisserait du JSON en clair dans la page.
    morceaux.push(
      `<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, "\\u003c")}</script>`,
    )
  }

  return morceaux.join("\n\n")
}

/** Une requête écartée parce qu'un article la couvre déjà. */
interface Ecarte {
  mot_cle: string
  position: number
  impressions: number
  slug: string
  par: string
}

/**
 * Choisit le mot-clé à viser à partir de la Search Console.
 *
 * Le diagnostic est rendu avec le choix : sans lui, la sélection stratégique se
 * dégrade en choix libre sans que rien ne le signale, et on croit qu'elle
 * fonctionne.
 */
async function choisirMotCle(
  articles: ArticleConnu[],
): Promise<{ motCle: string | null; diagnostic: string; ecartes: Ecarte[] }> {
  let mots: Awaited<ReturnType<typeof getTopKeywords>>
  try {
    mots = await getTopKeywords(200)
  } catch (e) {
    const raison = e instanceof Error ? e.message.slice(0, 200) : "injoignable"
    console.warn("[cron/redaction-seo] Search Console indisponible:", raison)
    return { motCle: null, diagnostic: `Search Console injoignable : ${raison}`, ecartes: [] }
  }

  const eligibles = mots
    .filter(
      (m) =>
        m.position >= POSITION_MIN &&
        m.position <= POSITION_MAX &&
        m.impressions >= IMPRESSIONS_MIN &&
        // Une requête de marque ne se travaille pas par un article.
        !/auto[- ]?école magazine|autoecolemagazine/i.test(m.keyword),
    )
    // Le plus d'impressions d'abord : c'est la demande réelle, pas la position.
    .sort((a, b) => b.impressions - a.impressions)

  // Une requête déjà couverte par un article est écartée, quelle que soit sa
  // position : c'est le cas où la Search Console insiste le plus. L'article
  // existant la fait apparaître hors du podium, elle reste dans la zone « à
  // travailler », et chaque passage en écrivait un de plus.
  const libres: typeof eligibles = []
  const ecartes: Ecarte[] = []
  for (const r of eligibles) {
    const c = couvertPar(r.keyword, articles)
    if (!c) libres.push(r)
    else ecartes.push({ mot_cle: r.keyword, position: r.position, impressions: r.impressions, slug: c.slug, par: c.par })
  }
  const candidat = libres[0]
  const bilan = `${eligibles.length} requêtes éligibles sur ${mots.length}, dont ${ecartes.length} déjà couvertes`

  if (!candidat) {
    return {
      motCle: null,
      diagnostic: `${bilan} : aucune requête libre entre la ${POSITION_MIN}e et la ${POSITION_MAX}e place avec ${IMPRESSIONS_MIN}+ impressions.`,
      ecartes,
    }
  }
  return {
    motCle: candidat.keyword,
    diagnostic: `${bilan} ; retenue : position ${candidat.position}, ${candidat.impressions} impressions.`,
    ecartes,
  }
}

export async function GET(req: Request) {
  if (req.headers.get("Authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const params = new URL(req.url).searchParams
  // `?dry_run=1` : tout se déroule, rien n'est déposé sur WordPress. C'est
  // l'outil de vérification, jamais un réglage du cron.
  const dryRun = params.get("dry_run") === "1"
  const sujetImpose = params.get("sujet") ?? undefined
  const motCleImpose = params.get("mot_cle") ?? undefined
  // `?doublon=1` : écrit un nouvel article sur un mot-clé imposé que le site
  // couvre déjà. Sans lui, la demande est refusée avant de payer la rédaction.
  const accepterDoublon = params.get("doublon") === "1"
  const forcerRelecture = params.get("relire") === "1"
  // `?source=veille` : partir de la meilleure idée de veille non traitée plutôt
  // que de la Search Console. C'est l'autre voie éditoriale — l'actualité —
  // là où la Search Console sert le fond. Si aucune idée n'est disponible, on
  // retombe silencieusement sur la Search Console : un passage doit toujours
  // produire un article.
  const sourceVeille = params.get("source") === "veille"

  try {
    if (!isCromeConfigured()) {
      return Response.json(
        { status: "error", error: "CROME_INGEST_URL / CROME_INGEST_SECRET absents" },
        { status: 500 },
      )
    }

    // Les titres déjà en ligne servent deux fois : le hub s'en sert pour ne pas
    // réécrire l'existant (deux articles proches se cannibalisent et perdent
    // leur classement TOUS LES DEUX), et le choix du mot-clé pour écarter ce qui
    // est déjà traité.
    // « publish,draft » et non « publish » : un article retenu pour relecture
    // reste en brouillon, parfois des jours. L'omettre a fait réécrire deux fois
    // le même titre à deux passages d'affilée — exactement la cannibalisation
    // que cette liste sert à éviter.
    const existants = await listAllPosts("publish,draft").catch(() => [] as WPPost[])
    const titres = existants.map((p) => texteNu(p.title.rendered)).slice(0, 200)
    // Les publiés d'abord : à couverture égale, l'article désigné comme « déjà
    // là » doit être un article en ligne, pas un brouillon.
    const connus: ArticleConnu[] = [...existants]
      .sort((x, y) => Number(y.status === "publish") - Number(x.status === "publish"))
      .map((p) => ({ titre: texteNu(p.title.rendered), slug: p.slug }))

    // Un mot-clé imposé passe la même garde que celui de la Search Console :
    // les rattrapages du 15/10/2026 ont republié des sujets déjà en ligne.
    if (motCleImpose && !accepterDoublon) {
      const deja = couvertPar(motCleImpose, connus)
      if (deja) {
        return Response.json(
          {
            status: "error",
            step: "cannibalisation",
            error: `« ${motCleImpose} » est déjà couvert par « ${deja.titre} » (${deja.slug}, reconnu par ${deja.par}).`,
            existant: deja.slug,
            conseil: "Mettre à jour l'article existant plutôt que d'en écrire un second — ou forcer un nouvel article avec ?doublon=1.",
          },
          { status: 409 },
        )
      }
    }

    // L'angle vient, par ordre de priorité : du paramètre, de la veille, puis
    // de la Search Console.
    const idee =
      sourceVeille && !sujetImpose && !motCleImpose ? await prochaineIdeeVeille() : null
    const sujet = sujetImpose ?? (idee ? `${idee.titre}` : undefined)
    const note = idee ? consigneVeille(idee) : undefined

    // Un mot-clé, un sujet imposé ou une idée de veille court-circuitent la
    // Search Console : l'angle est déjà décidé.
    const choix =
      motCleImpose || sujet
        ? {
            motCle: null,
            diagnostic: idee
              ? `idée de veille #${idee.id} (priorité ${idee.priorite})`
              : "angle imposé par l'appelant",
            ecartes: [] as Ecarte[],
          }
        : await choisirMotCle(connus)
    const motCle = motCleImpose ?? choix.motCle ?? undefined
    // La requête la plus vue parmi celles qu'un article couvre déjà : c'est
    // l'article à mettre à jour si l'on veut gagner des places dessus.
    const miseAJourSuggeree = choix.ecartes[0] ?? null

    // Le catalogue du studio se lit AVANT la rédaction, et son résultat sert
    // deux fois : le rédacteur choisit la scène qui montre ce dont il parle, et
    // l'illustration réclame ensuite un format que la marque possède vraiment.
    // Lu après, comme il l'était, `scene_visuel` ne pouvait que revenir vide et
    // chaque article de la marque recevait la même scène par défaut.
    const { scenes, formats } = await fetchCatalogue()

    const rendu = await requestArticle({
      sujet,
      note,
      // Un article issu de la veille relève du régime ACTUALITÉ : sans lui, la
      // moindre règle de droit citée le retiendrait, et la voie actu ne
      // publierait jamais rien.
      regime: idee ? "actu" : undefined,
      mot_cle: motCle,
      // Le hub plafonne à 60 : on lui donne les plus récents, pas les 200.
      titres_existants: titres.slice(0, 60),
      longueur: LONGUEUR,
      forcer_relecture: forcerRelecture,
      scenes,
    })

    if (rendu.error || !rendu.article || !rendu.publication) {
      console.error("[cron/redaction-seo] rédaction:", rendu.error ?? rendu.reason)
      return Response.json(
        { status: "error", step: "crome_redaction", error: rendu.error ?? rendu.reason },
        { status: 502 },
      )
    }

    const article = rendu.article
    const verdict = rendu.publication

    // Le maillage interne, AVANT l'assemblage : seul le corps rédigé reçoit des
    // liens, pas la FAQ ni le bloc « À retenir ». Le hub choisit des ancres dans
    // le texte existant et pose les liens ; il ne réécrit rien d'autre.
    // Non bloquant : un article sans lien reste un article, et le rattrapage
    // quotidien (`maillage-interne`) y reviendra de toute façon.
    const maillage = await maillerArticle({
      article: { titre: article.titre, contenu: article.corps_html, format: "html" },
      candidats: candidatsMaillage(existants),
    })
    if (maillage.ok && maillage.contenu) article.corps_html = maillage.contenu
    else if (maillage.error) console.warn("[cron/redaction-seo] maillage non appliqué:", maillage.error)
    const rapportMaillage = {
      liens: maillage.liens?.length ?? 0,
      cibles: (maillage.liens ?? []).map((l) => l.url),
      ecartes: maillage.ecartes?.length ?? 0,
      motif: maillage.motif ?? maillage.error ?? null,
    }
    // Validation automatique (30/11/2026) : le verdict « relire » du hub ne
    // retient plus l'article en brouillon — voir `lib/seo/validation`.
    const statut = statutDePublication(verdict)

    // Le visuel. Non bloquant : un article sans vignette reste un article, et la
    // rédaction a déjà coûté plusieurs minutes de modèle.
    let imageUrl: string | null = null
    let mediaId: number | undefined
    let imageErreur: string | undefined
    if (!dryRun) {
      const scene = scenes.some((s) => s.key === article.scene_visuel)
        ? article.scene_visuel
        : undefined
      // 3:2 est le format « Blog/Article » — un 1:1 serait rogné en vignette et
      // un 9:16 illisible en tête d'article. Mais on ne le demande que si la
      // marque l'a : c'est en réclamant un 3:2 que cette marque n'avait pas que
      // le premier article de LOU est sorti sans vignette.
      // Seules la scène et le format sont fixés. La lumière, le style et le lieu
      // sont laissés au studio, qui les tire au sort parmi ceux que la scène
      // accepte. Cinq couvertures identiques du 10 au 14/09/2026 : la scène
      // `driving` était choisie chaque jour et fixait tout son décor — corrigé
      // côté studio (axe lieu, six scènes de plus pour les sujets du magazine).
      let media = await requestImage({
        scene,
        format: formatArticle(formats),
        destination: "couverture_article",
      })
      // L'attente du studio est bornée à 45 s et le 3:2 la dépasse presque
      // toujours : sans cette reprise, l'image aboutissait quelques secondes
      // après qu'on l'ait déclarée perdue.
      if (!media.image_url && media.generation_id && media.status !== "error") {
        media = await attendreImage(media.generation_id)
      }
      if (media.image_url) {
        imageUrl = media.image_url
        const extension = media.image_url.toLowerCase().includes(".png") ? "png" : "jpg"
        const id = await uploadMedia(media.image_url, `${article.slug}.${extension}`)
        if (id) mediaId = id
        else imageErreur = "médiathèque WordPress : téléversement refusé"
      } else {
        imageErreur = media.error ?? media.reason ?? `studio : ${media.status ?? "sans réponse"}`
      }
      if (imageErreur) console.warn("[cron/redaction-seo] pas de vignette:", imageErreur)
    }

    const contenu = assembler(article, rendu.jsonld ?? [])

    if (dryRun) {
      return Response.json({
        status: "ok",
        dry_run: true,
        publie: false,
        titre: article.titre,
        slug: article.slug,
        mot_cle: article.mot_cle_principal,
        mot_cle_source: motCleImpose ? "paramètre" : motCle ? "search-console" : "moteur",
        mot_cle_diagnostic: choix.diagnostic,
        mots_cles_ecartes: choix.ecartes.slice(0, 10),
        mise_a_jour_suggeree: miseAJourSuggeree,
        angle_source: idee ? "veille" : sujetImpose ? "paramètre" : motCle ? "search-console" : "moteur",
        veille_id: idee?.id ?? null,
        statut_conseille: verdict.statut_conseille,
        // La scène retenue par le rédacteur. Vide = scène par défaut de la marque :
        // c'est le signal que le catalogue n'a pas été lu ou qu'aucune scène ne
        // collait, et non un détail cosmétique.
        scene: article.scene_visuel || null,
        motif: verdict.motif,
        bloquants: verdict.bloquants,
        mineurs: verdict.mineurs,
        longueur_html: contenu.length,
        nb_faq: article.faq?.length ?? 0,
        maillage: rapportMaillage,
      })
    }

    // Une catégorie absente ne doit pas coûter l'article : on dépose sans.
    // Mais on ne se tait pas non plus — c'est un `.catch(() => null)` muet qui a
    // laissé 13 articles partir en « Non classé » pendant tout septembre 2026,
    // sans que rien nulle part n'en porte la trace.
    const classement = classerArticle({
      titre: article.titre,
      slug: article.slug,
      extrait: article.meta_description,
    })
    let categorie: number | null = null
    let categorieErreur: string | undefined
    try {
      categorie = await findOrCreateCategory(classement.rubrique)
    } catch (e) {
      categorieErreur = e instanceof Error ? e.message : String(e)
      console.error(
        `[cron/redaction-seo] rubrique « ${classement.rubrique} » introuvable :`,
        categorieErreur,
      )
    }

    const depose = await createPost({
      title: article.titre,
      slug: article.slug,
      content: contenu,
      excerpt: article.meta_description,
      status: statut,
      ...(categorie ? { categories: [categorie] } : {}),
      ...(mediaId ? { featured_media: mediaId } : {}),
    })

    // L'idée n'est marquée qu'ici, une fois l'article réellement déposé : un
    // échec en amont doit pouvoir rejouer la même idée au passage suivant.
    if (idee) await marquerIdeeTraitee(idee.id)

    // WordPress retire les balises `<script>` pour les comptes sans le droit
    // `unfiltered_html`. Le dire plutôt que laisser croire aux données
    // structurées : une FAQ non balisée ne remonte pas dans les aperçus IA.
    const jsonldConserve = (depose.content?.rendered ?? "").includes("application/ld+json")

    // Le hub a déjà alerté (ou non) au moment du verdict. On rapporte ce qu'il
    // dit, pour qu'un « retenu » sans alerte partie se voie.
    const alerte =
      statut === "publish"
        ? "sans objet (article publié)"
        : rendu.alerte?.envoyee
          ? "Telegram, envoyée par le hub"
          : `NON ENVOYÉE — ${rendu.alerte?.erreur ?? "le hub n'a pas alerté"}`
    if (statut === "draft" && !rendu.alerte?.envoyee) {
      console.error("[cron/redaction-seo] brouillon retenu sans alerte :", rendu.alerte?.erreur)
    }

    return Response.json({
      status: "ok",
      publie: statut === "publish",
      // « automatique » : le hub disait « relire », l'article est parti quand même.
      validation: verdict.statut_conseille === "publier" ? "hub" : statut === "publish" ? "automatique" : "relecture",
      wp_id: depose.id,
      url: depose.link,
      titre: article.titre,
      mot_cle: article.mot_cle_principal,
      mot_cle_source: motCleImpose ? "paramètre" : motCle ? "search-console" : "moteur",
      mot_cle_diagnostic: choix.diagnostic,
      mots_cles_ecartes: choix.ecartes.slice(0, 10),
      mise_a_jour_suggeree: miseAJourSuggeree,
      angle_source: idee ? "veille" : sujetImpose ? "paramètre" : motCle ? "search-console" : "moteur",
      veille_id: idee?.id ?? null,
      statut_conseille: verdict.statut_conseille,
      // La scène retenue par le rédacteur. Vide = scène par défaut de la marque :
      // c'est le signal que le catalogue n'a pas été lu ou qu'aucune scène ne
      // collait, et non un détail cosmétique.
      scene: article.scene_visuel || null,
      motif: verdict.motif,
      bloquants: verdict.bloquants,
      mineurs: verdict.mineurs,
      jsonld_conserve: jsonldConserve,
      rubrique: {
        nom: classement.rubrique,
        id: categorie,
        score: classement.score,
        second: classement.second?.rubrique ?? null,
        // Comme `image_error` : dire pourquoi l'article part sans rubrique
        // plutôt que de laisser un `null` qu'aucun journal ne relèvera.
        erreur: categorieErreur,
      },
      maillage: rapportMaillage,
      image_url: imageUrl,
      // Distinct d'un `null` muet : dire pourquoi il n'y a pas de vignette.
      image_error: mediaId ? undefined : imageErreur,
      alerte_relecture: alerte,
    })
  } catch (err) {
    console.error("[cron/redaction-seo]", err instanceof Error ? err.message : err)
    return Response.json(
      { status: "error", error: err instanceof Error ? err.message : "Erreur rédaction" },
      { status: 500 },
    )
  }
}
