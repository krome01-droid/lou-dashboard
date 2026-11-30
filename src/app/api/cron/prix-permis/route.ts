import {
  listAllPosts,
  createPost,
  uploadMedia,
  findOrCreateCategory,
  type WPPost,
} from "@/lib/wordpress/client"
import {
  requestArticle,
  fetchCatalogue,
  maillerArticle,
  isCromeConfigured,
  type ArticleRedige,
  type CandidatLien,
} from "@/lib/crome/client"
import {
  listerVilles,
  dossierVille,
  normaliser,
  slugifier,
  codeDept,
  MIN_AUTO_ECOLES,
  type VilleAnnuaire,
  type DossierVille,
} from "@/lib/villes/annuaire"
import { indexerTarifs, LIBELLES, type Formule, type TarifsZone, type StatFormule, type TarifsEcole } from "@/lib/villes/tarifs"
import { SOURCES_PRIX, sourcesPourRedacteur } from "@/lib/villes/sources-prix"
import { echapper, texteNu, contientSequence, de } from "@/lib/villes/texte"
import { couvertureDeVille } from "@/lib/villes/couverture"
import { statutDePublication } from "@/lib/seo/validation"

// « Prix du permis à [ville] » : une page par ville, en parallèle des guides.
//
// Demandé par Armel le 30/11/2026, dans la stratégie « devenir le média numéro
// 1 du permis » : la requête « prix permis + ville » est l'une des plus
// cherchées du secteur, et aucun concurrent n'a de chiffres LOCAUX vérifiables.
// Nous en avons : l'annuaire porte les grilles de 1 133 écoles, relevées sur
// leurs sites (`lib/villes/tarifs`). Le reste du cadre — droit, examen du code,
// études nationales — vient de `lib/villes/sources-prix`, sourcé et daté.
//
// Trois niveaux de précision, le plus fin disponible l'emporte :
//   1. la VILLE, dès que trois grilles distinctes y donnent un forfait B ;
//   2. le DÉPARTEMENT, au même seuil ;
//   3. le NATIONAL (toutes les grilles de l'annuaire, plus les études).
// La page dit toujours à quel niveau elle parle. Elle n'invente jamais un prix
// local : sans grille locale, elle le dit et renvoie aux devis.
//
// Comme pour les guides : le tableau des prix est bâti par le CODE à partir
// des grilles, jamais par le modèle, qui pourrait arrondir un chiffre.

const CATEGORIE = "Financement du permis"
const LONGUEUR = 1500
/** Grilles distinctes nécessaires pour citer une médiane à un niveau donné. */
const SEUIL_MEDIANE = 3
const PREFIXE = "prix-permis-"

type Niveau = "ville" | "departement" | "national"

function euros(n: number): string {
  return `${n.toLocaleString("fr-FR").replace(/\u202f|\u00a0/g, " ")} €`
}

function moisFr(releve: string | null): string {
  if (!releve || !/^\d{4}-\d{2}/.test(releve)) return "date non précisée"
  const [a, m] = releve.split("-")
  const mois = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"]
  return `${mois[Number(m) - 1] ?? ""} ${a}`.trim()
}

function stat(z: TarifsZone, f: Formule): StatFormule | undefined {
  return z.stats.find((s) => s.formule === f)
}

/** Le niveau le plus fin où le forfait B a assez de grilles pour une médiane. */
function niveau(villeZ: TarifsZone, deptZ: TarifsZone): Niveau {
  if ((stat(villeZ, "permis_b")?.n ?? 0) >= SEUIL_MEDIANE) return "ville"
  if ((stat(deptZ, "permis_b")?.n ?? 0) >= SEUIL_MEDIANE) return "departement"
  return "national"
}

/** Les villes qui ont déjà leur page de prix : slug `prix-permis-{ville}`, mot à mot. */
function villesCouvertes(posts: WPPost[]): string[][] {
  return posts
    .filter((p) => p.slug.startsWith(PREFIXE))
    .map((p) => p.slug.slice(PREFIXE.length).replace(/-(2026|guide|\d{10,})$/, "").split("-").filter(Boolean))
}

function estCouverte(v: VilleAnnuaire, empreintes: string[][]): boolean {
  const seq = slugifier(v.nom).split("-").filter(Boolean)
  // Égalité stricte et non simple inclusion : « prix-permis-saint-denis »
  // couvre Saint-Denis, il ne couvre pas Denis.
  return empreintes.some((mots) => mots.length === seq.length && contientSequence(mots, seq))
}

function lignesStats(z: TarifsZone): string[] {
  return z.stats.map((s) =>
    s.n >= SEUIL_MEDIANE
      ? `- ${s.libelle} : médiane ${euros(s.mediane)}, de ${euros(s.min)} à ${euros(s.max)} (${s.n} grilles distinctes)`
      : `- ${s.libelle} : ${s.n === 1 ? `une seule grille, ${euros(s.min)}` : `${s.n} grilles, de ${euros(s.min)} à ${euros(s.max)}`} — trop peu pour une médiane`,
  )
}

function ligneEcole(e: TarifsEcole): string {
  const prix = (Object.keys(LIBELLES) as Formule[])
    .filter((f) => e.prix[f] !== undefined)
    .map((f) => `${LIBELLES[f].split(" (")[0]} ${euros(e.prix[f] as number)}`)
    .join(" ; ")
  return `- ${e.nom}${e.reseau ? " (prix national d'un réseau)" : ""} — relevé ${moisFr(e.releve)} — ${prix}`
}

/** Le dossier du rédacteur. Tout chiffre qu'il cite doit venir d'ici. */
function consigne(d: DossierVille, villeZ: TarifsZone, deptZ: TarifsZone, natZ: TarifsZone, niv: Niveau): string {
  const v = d.ville
  const b = (z: TarifsZone) => stat(z, "permis_b")
  const reponse =
    niv === "ville"
      ? `À ${v.nom}, le forfait permis B relevé dans ${b(villeZ)!.n} auto-écoles va de ${euros(b(villeZ)!.min)} à ${euros(b(villeZ)!.max)}, médiane ${euros(b(villeZ)!.mediane)}.`
      : niv === "departement"
        ? `Le magazine n'a pas assez de grilles à ${v.nom} même pour une médiane ; dans le département (${v.dept}), le forfait permis B relevé dans ${b(deptZ)!.n} auto-écoles va de ${euros(b(deptZ)!.min)} à ${euros(b(deptZ)!.max)}, médiane ${euros(b(deptZ)!.mediane)}.`
        : `Le magazine n'a pas de grilles de prix en nombre suffisant à ${v.nom} ni dans son département : parle avec les repères nationaux, en le disant, et renvoie aux devis des ${d.nb} auto-écoles de la ville.`

  const lignes: (string | null)[] = [
    `PAGE « PRIX DU PERMIS » — ${v.nom} (${v.dept}). Une page de SERVICE : le lecteur veut savoir combien il va payer son permis à ${v.nom}, comment payer moins, et à qui demander un devis. Les données ci-dessous sont établies : cite-les avec leur source et NE LES METS PAS dans « verifications ». N'affirme AUCUN prix, montant ou date qui n'y figure pas.`,
    "",
    `NIVEAU DE PRÉCISION : ${niv === "ville" ? "VILLE" : niv === "departement" ? "DÉPARTEMENT" : "NATIONAL"}. ${reponse}`,
    "",
    `TARIFS RELEVÉS PAR AUTO-ÉCOLE MAGAZINE SUR LES SITES DES ÉCOLES (« selon les grilles relevées par Auto-École Magazine », mois de relevé indiqué). Une grille de réseau à prix national ne compte qu'une fois.`,
    villeZ.ecoles.length ? `À ${v.nom} (${villeZ.ecoles.length} écoles avec une grille) :` : `À ${v.nom} : aucune grille relevée.`,
    ...lignesStats(villeZ),
    ...villeZ.ecoles.slice(0, 20).map(ligneEcole),
    deptZ.ecoles.length ? `Dans le département ${v.dept} (${deptZ.ecoles.length} écoles avec une grille) :` : `Dans le département ${v.dept} : aucune grille relevée.`,
    ...lignesStats(deptZ),
    `En France, dans tout l'annuaire (${natZ.ecoles.length} écoles avec une grille, relevés de ${moisFr(natZ.releveLePlusAncien)} à ${moisFr(natZ.releveLePlusRecent)}) :`,
    ...lignesStats(natZ),
    "",
    "LES AUTO-ÉCOLES DE LA VILLE (annuaire du magazine)",
    `- ${d.nb} auto-écoles recensées à ${v.nom} ; ${d.nbPermisUnEuro} partenaires du permis à 1 € par jour ; ${d.nbCpf} acceptent le CPF ; ${d.nbLabelQualite} labellisées.`,
    `- Formations proposées (nombre d'établissements) : ${d.formations.slice(0, 8).map((f) => `${f.libelle} (${f.nb})`).join(", ")}.`,
    d.tauxReussiteMedian !== null ? `- Taux de réussite officiel au permis B : médiane ${d.tauxReussiteMedian} % sur ${d.nbAvecTaux} établissements. Un taux élevé n'abaisse pas le forfait, mais il limite le risque de repasser l'examen et de racheter des heures.` : null,
    `- Comparateur et demandes de devis : ${d.urlAnnuaire}`,
    "",
    "REPÈRES NATIONAUX SOURCÉS (cite la source entre parenthèses, avec son année ; respecte la réserve quand il y en a une)",
    sourcesPourRedacteur(),
    "",
    "STRUCTURE ATTENDUE DU CORPS (H2 dans cet ordre, H3 dedans si utile)",
    `1. Combien coûte le permis de conduire à ${v.nom} en 2026 — la réponse chiffrée au niveau de précision indiqué, et ce que couvre un forfait.`,
    `2. Ce que comprend le prix, poste par poste — frais d'inscription, code, examen du code (30 € [S2]), heures de conduite, accompagnement à l'examen (plafonné [S1]).`,
    `3. Boîte manuelle, automatique, conduite accompagnée : les écarts de prix — d'après les médianes disponibles, et le minimum légal d'heures [S6].`,
    "4. Pourquoi la facture finale dépasse souvent le forfait — heures supplémentaires, échec à l'examen ; n'avance aucun nombre moyen d'heures.",
    `5. Payer son permis moins cher à ${v.nom} — permis à 1 € par jour [S5] (${d.nbPermisUnEuro} partenaires locaux), CPF (${d.nbCpf} écoles ; conditions actuelles à vérifier sur moncompteformation.gouv.fr), aide aux apprentis [S7], aides de la région, du département ou de la ville : n'en invente AUCUNE, dis où le lecteur vérifie.`,
    `6. Comparer les devis des auto-écoles de ${v.nom} — affichage obligatoire des tarifs [S1], évaluation de départ, ce qu'il faut demander par écrit.`,
    "",
    "RÈGLES PROPRES À CETTE PAGE",
    `- Le magazine ajoute APRÈS ton corps le tableau des tarifs relevés et la liste des sources : n'écris ni tableau de prix ni bibliographie.`,
    "- Ne cite pas une école pour la recommander : les prix illustrent, ils ne classent pas. Ne dis jamais qu'une école est « la moins chère » sans dire que c'est d'après les grilles relevées, et à quelle date.",
    `- Le titre commence par « Prix du permis à ${v.nom} » ou « Prix du permis de conduire à ${v.nom} », mentionne 2026 et, si le niveau est VILLE, le prix médian. Le slug sera imposé par le magazine.`,
    `- Réponse directe : le prix au niveau de précision indiqué, en une phrase, avec sa source.`,
  ]
  return lignes.filter((l): l is string => l !== null).join("\n")
}

function tableauZone(titre: string, z: TarifsZone): string {
  const lignes = z.stats
    .map((s) => `<tr><td>${echapper(s.libelle)}</td><td>${s.n >= SEUIL_MEDIANE ? euros(s.mediane) : "—"}</td><td>${euros(s.min)} – ${euros(s.max)}</td><td>${s.n}</td></tr>`)
    .join("\n")
  return [
    `<h3>${echapper(titre)}</h3>`,
    `<table class="aem-tableau-prix"><thead><tr><th>Formule</th><th>Prix médian</th><th>Fourchette relevée</th><th>Grilles</th></tr></thead><tbody>`,
    lignes,
    `</tbody></table>`,
  ].join("\n")
}

/** Le bloc des prix : des données, pas de la prose — donc du code. */
function blocPrix(d: DossierVille, villeZ: TarifsZone, deptZ: TarifsZone, natZ: TarifsZone, guide: WPPost | undefined): string {
  const v = d.ville
  const formules: Formule[] = ["permis_b", "permis_b_auto", "aac", "code", "heure"]
  const liens = new Map(d.fiches.map((f) => [f.id, f.url]))
  const ecoles = [...villeZ.ecoles].sort((a, b) => (a.prix.permis_b ?? 1e9) - (b.prix.permis_b ?? 1e9))
  const morceaux: string[] = [
    `<div class="aem-prix-permis">`,
    `<h2>Les tarifs relevés par Auto-École Magazine</h2>`,
    `<p>Prix affichés par les auto-écoles sur leurs propres sites, relevés par le magazine (${moisFr(natZ.releveLePlusAncien)} – ${moisFr(natZ.releveLePlusRecent)}). Un forfait peut changer à tout moment : seul le devis de l'école fait foi. Une grille commune à tout un réseau n'est comptée qu'une fois dans les médianes.</p>`,
  ]
  if (ecoles.length) {
    const tr = ecoles
      .map((e) => {
        const cases = formules.map((f) => `<td>${e.prix[f] !== undefined ? euros(e.prix[f] as number) : "—"}</td>`).join("")
        // Le lien vient de la fiche du dossier (même identifiant) : c'est elle
        // qui connaît le permalien, et la fiche porte le formulaire de devis.
        const url = liens.get(e.id)
        const nom = url ? `<a href="${echapper(url)}">${echapper(e.nom)}</a>` : echapper(e.nom)
        return `<tr><td>${nom}${e.reseau ? " <em>(prix du réseau)</em>" : ""}</td>${cases}<td>${echapper(moisFr(e.releve))}</td></tr>`
      })
      .join("\n")
    morceaux.push(
      `<h3>Les auto-écoles ${echapper(de(v.nom))} qui affichent leurs prix</h3>`,
      `<table class="aem-tableau-prix"><thead><tr><th>Auto-école</th>${formules.map((f) => `<th>${echapper(LIBELLES[f].split(" (")[0])}</th>`).join("")}<th>Relevé</th></tr></thead><tbody>`,
      tr,
      `</tbody></table>`,
    )
  } else {
    morceaux.push(`<p>Aucune des ${d.nb} auto-écoles ${echapper(de(v.nom))} recensées n'a encore de grille relevée par le magazine : demandez un devis à plusieurs d'entre elles pour comparer.</p>`)
  }
  if (villeZ.stats.length) morceaux.push(tableauZone(`À ${v.nom}`, villeZ))
  if (deptZ.stats.length) morceaux.push(tableauZone(`Dans le département (${v.dept})`, deptZ))
  morceaux.push(tableauZone("En France (tout l'annuaire du magazine)", natZ))
  morceaux.push(
    `<p><a href="${echapper(d.urlAnnuaire)}">Comparer les ${d.nb} auto-écoles ${echapper(de(v.nom))} et leur demander un devis</a>${guide ? ` · <a href="${echapper(guide.link)}">Le guide des auto-écoles ${echapper(de(v.nom))}</a>` : ""}</p>`,
    `<h2>Sources</h2>`,
    `<ul>${SOURCES_PRIX.map((s) => `<li>${echapper(s.auteur)}${s.url ? ` — <a href="${echapper(s.url)}" rel="nofollow noopener" target="_blank">consulter</a>` : ""}${s.reserve ? ` <em>(${echapper(s.reserve)})</em>` : ""}</li>`).join("")}<li>Annuaire d'Auto-École Magazine : ${natZ.ecoles.length} grilles tarifaires relevées sur les sites des auto-écoles.</li></ul>`,
    `</div>`,
  )
  return morceaux.join("\n")
}

function assembler(a: ArticleRedige, blocHtml: string, jsonld: unknown[]): string {
  const morceaux: string[] = [
    `<p class="reponse-directe"><strong>${echapper(a.reponse_directe)}</strong></p>`,
    `<p>${echapper(a.chapo)}</p>`,
    a.corps_html,
    blocHtml,
  ]
  if (a.points_cles?.length) {
    morceaux.push("<h2>À retenir</h2>", `<ul>${a.points_cles.map((p) => `<li>${echapper(p)}</li>`).join("")}</ul>`)
  }
  if (a.faq?.length) {
    morceaux.push("<h2>Questions fréquentes</h2>")
    for (const q of a.faq) morceaux.push(`<h3>${echapper(q.question)}</h3>`, `<p>${echapper(q.reponse)}</p>`)
  }
  if (jsonld?.length) {
    morceaux.push(`<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, "\\u003c")}</script>`)
  }
  return morceaux.join("\n\n")
}

function candidatsMaillage(posts: WPPost[]): CandidatLien[] {
  return posts
    .filter((p) => p.status === "publish" && p.link)
    .map((p) => ({
      url: p.link,
      titre: texteNu(p.title.rendered),
      resume: texteNu(p.excerpt?.rendered ?? "").slice(0, 300) || undefined,
      type: p.slug.startsWith(PREFIXE) ? "prix du permis d'une ville" : /^(les-)?auto-ecoles?-/.test(p.slug) ? "guide de ville" : "article",
    }))
}

/** Le guide de la ville, s'il existe : la page de prix y renvoie. */
function guideDeLaVille(v: VilleAnnuaire, posts: WPPost[]): WPPost | undefined {
  const attendu = `auto-ecoles-${v.slug}`
  return posts.find((p) => p.status === "publish" && (p.slug === attendu || p.slug.startsWith(`${attendu}-`)))
}

export async function GET(req: Request) {
  if (req.headers.get("Authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const params = new URL(req.url).searchParams
  // `?dry_run=1` : rédaction et maillage ont lieu, rien n'est déposé ni illustré.
  const dryRun = params.get("dry_run") === "1"
  // `?ville=amiens` (slug ou nom) : une ville précise, couverte ou non.
  const villeImposee = params.get("ville")?.trim() || undefined
  // `?liste=1` : la file, sans rien rédiger. `?brief=1` : le dossier de la
  // prochaine ville, sans rien rédiger — pour lire ce que le rédacteur lira.
  const seulementListe = params.get("liste") === "1"
  const seulementBrief = params.get("brief") === "1"

  try {
    // Illisible, la liste WordPress ne doit pas se taire : toutes les villes
    // paraîtraient libres et la chaîne réécrirait Paris.
    let posts: WPPost[]
    try {
      posts = await listAllPosts("publish,draft")
    } catch (e) {
      return Response.json({ status: "error", step: "lecture_wordpress", error: e instanceof Error ? e.message.slice(0, 200) : "liste WordPress illisible" }, { status: 502 })
    }
    if (posts.length === 0) {
      return Response.json({ status: "error", step: "lecture_wordpress", error: "WordPress a rendu zéro article." }, { status: 502 })
    }

    const [villes, index] = await Promise.all([listerVilles(), indexerTarifs(codeDept)])
    const empreintes = villesCouvertes(posts)
    // Les plus grandes villes d'abord — ce sont celles où la requête est la
    // plus cherchée —, outre-mer compris.
    const file = villes.filter((v) => !estCouverte(v, empreintes))
    const natZ = index.national()

    if (seulementListe) {
      return Response.json({
        status: "ok",
        villes_eligibles: villes.length,
        couvertes: villes.length - file.length,
        grilles_tarifaires: index.total,
        file: file.slice(0, 200).map((v) => {
          const n = stat(index.ville(v), "permis_b")?.n ?? 0
          return `${v.nom} (${v.dept}) : ${v.nb} écoles, ${n} grille(s) B`
        }),
      })
    }

    let ville: VilleAnnuaire | undefined
    let dossier: DossierVille | undefined
    if (villeImposee) {
      const cle = normaliser(villeImposee)
      ville = villes.find((v) => normaliser(v.nom) === cle || v.slug === villeImposee || v.cle.startsWith(`${cle}|`))
      if (!ville) return Response.json({ status: "error", error: `Ville inconnue de l'annuaire ou sous ${MIN_AUTO_ECOLES} fiches : « ${villeImposee} ».` }, { status: 404 })
      dossier = await dossierVille(ville)
    } else {
      // Même garde que les guides : une ville qui tombe sous le minimum une fois
      // dédoublonnée ne doit pas bloquer la file nuit après nuit.
      for (const candidate of file.slice(0, 10)) {
        const d = await dossierVille(candidate)
        if (d.nb >= MIN_AUTO_ECOLES) { ville = candidate; dossier = d; break }
      }
      if (!ville || !dossier) {
        console.error("[cron/prix-permis] file vide")
        return Response.json({ status: "ok", publie: false, motif: "file_vide", message: "Toutes les villes éligibles ont leur page de prix." })
      }
    }

    const villeZ = index.ville(ville)
    const deptZ = index.departement(ville.dept)
    const niv = niveau(villeZ, deptZ)
    const brief = consigne(dossier, villeZ, deptZ, natZ, niv)
    if (seulementBrief) {
      return Response.json({ status: "ok", ville: ville.nom, dept: ville.dept, niveau: niv, restantes: file.length, brief })
    }

    if (!isCromeConfigured()) {
      return Response.json({ status: "error", error: "CROME_INGEST_URL / CROME_INGEST_SECRET absents" }, { status: 500 })
    }
    const { scenes, formats } = await fetchCatalogue()
    const titres = posts.map((p) => texteNu(p.title.rendered))

    const rendu = await requestArticle({
      sujet: `Prix du permis de conduire à ${ville.nom} (${ville.dept}) en 2026 : tarifs relevés, aides et devis`,
      mot_cle: `prix permis ${ville.nom.toLowerCase()}`,
      note: brief,
      titres_existants: titres.slice(0, 60),
      longueur: LONGUEUR,
      scenes,
    })
    if (rendu.error || !rendu.article || !rendu.publication) {
      return Response.json({ status: "error", step: "crome_redaction", ville: ville.nom, error: rendu.error ?? rendu.reason }, { status: 502 })
    }
    const article = rendu.article
    const verdict = rendu.publication
    const statut = statutDePublication(verdict)

    const maillage = await maillerArticle({
      article: { titre: article.titre, contenu: article.corps_html, format: "html" },
      candidats: candidatsMaillage(posts),
    })
    if (maillage.ok && maillage.contenu) article.corps_html = maillage.contenu

    const slugsPris = new Set(posts.map((p) => p.slug))
    let slug = `${PREFIXE}${ville.slug}`
    if (slugsPris.has(slug)) slug = `${slug}-${ville.dept.toLowerCase()}`
    if (slugsPris.has(slug)) slug = `${slug}-${Date.now()}`
    const guide = guideDeLaVille(ville, posts)
    const contenu = assembler(article, blocPrix(dossier, villeZ, deptZ, natZ, guide), rendu.jsonld ?? [])
    const rapport = {
      ville: ville.nom, dept: ville.dept, niveau: niv,
      grilles_ville: villeZ.ecoles.length, grilles_departement: deptZ.ecoles.length,
      restantes: Math.max(file.length - 1, 0),
      titre: article.titre, slug,
      statut_conseille: verdict.statut_conseille, motif: verdict.motif,
      bloquants: verdict.bloquants, mineurs: verdict.mineurs,
      maillage: { liens: maillage.liens?.length ?? 0, motif: maillage.motif ?? maillage.error ?? null },
    }

    if (dryRun) {
      return Response.json({ status: "ok", dry_run: true, publie: false, ...rapport, contenu })
    }

    let mediaId: number | undefined
    let imageErreur: string | undefined
    const media = await couvertureDeVille(ville, formats)
    if (media.image_url) {
      const extension = media.image_url.toLowerCase().includes(".png") ? "png" : "jpg"
      const id = await uploadMedia(media.image_url, `${slug}.${extension}`)
      if (id) mediaId = id
      else imageErreur = "médiathèque WordPress : téléversement refusé"
    } else {
      imageErreur = media.error ?? media.reason ?? `studio : ${media.status ?? "sans réponse"}`
    }

    let categorieId: number | null = null
    try {
      categorieId = await findOrCreateCategory(CATEGORIE)
    } catch (e) {
      console.error(`[cron/prix-permis] rubrique « ${CATEGORIE} » introuvable :`, e instanceof Error ? e.message : e)
    }

    const depose = await createPost({
      title: article.titre,
      slug,
      content: contenu,
      excerpt: article.meta_description,
      status: statut,
      ...(categorieId ? { categories: [categorieId] } : {}),
      ...(mediaId ? { featured_media: mediaId } : {}),
    })

    return Response.json({
      status: "ok",
      publie: statut === "publish",
      validation: verdict.statut_conseille === "publier" ? "hub" : statut === "publish" ? "automatique" : "relecture",
      ...rapport,
      wp_id: depose.id, url: depose.link,
      image_error: mediaId ? undefined : imageErreur,
    })
  } catch (err) {
    console.error("[cron/prix-permis]", err instanceof Error ? err.message : err)
    return Response.json({ status: "error", error: err instanceof Error ? err.message : "Erreur prix du permis" }, { status: 500 })
  }
}
