import {
  listAllPosts,
  createPost,
  updatePost,
  getPostRaw,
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
  MIN_AUTO_ECOLES,
  type VilleAnnuaire,
  type DossierVille,
  type FicheAutoEcole,
} from "@/lib/villes/annuaire"
import { statutDePublication } from "@/lib/seo/validation"

// Les guides de ville : « Auto-école Le Mans (72) — Comparatif 32 établissements ».
//
// Demandé par Armel le 21/09/2026 : « ce type d'article fonctionne bien, fais
// des articles comme ça sur toutes les villes importantes en France ». Le
// modèle est le guide du Mans publié en mai — et ce qui le distingue d'un
// article générique, c'est qu'il est ANCRÉ dans l'annuaire du magazine :
// nombre d'établissements, notes et avis Google, formations proposées, taux de
// réussite au permis B, agréments. Ce guide-ci reproduit cette chaîne :
//
//   1. l'annuaire (`lib/villes/annuaire`) fournit le dossier de la ville —
//      chiffres agrégés et fiches ;
//   2. le hub CROME OS rédige à partir de ce dossier, sous ses règles
//      éditoriales et son verdict habituels (`rediger-article`) ;
//   3. le tableau des établissements est bâti ICI, par le code, à partir des
//      fiches — jamais par le modèle, qui pourrait arrondir un chiffre ;
//   4. maillage interne par le hub, couverture par le studio, dépôt dans la
//      catégorie « villes » avec le slug `auto-ecoles-{ville}`.
//
// « Ville importante » = ville de métropole avec au moins `MIN_AUTO_ECOLES`
// fiches dans l'annuaire, non encore couverte. Un passage traite UNE ville, la
// plus fournie qui reste : le wrapper cron coupe à 600 s et une rédaction en
// prend 300 à 400 ; le crontab appelle donc la route plusieurs fois par nuit.
//
// Le slug `les-auto-ecoles-de-{ville}` est réservé : c'est la convention des
// PAGES de l'annuaire, vers lesquelles la recherche du site redirige. Les
// guides prennent `auto-ecoles-{ville}`, la forme de l'article témoin.

const CATEGORIE = "villes"
/**
 * Longueur demandée au rédacteur : 1 800 mots, plus 40 par établissement, sans
 * dépasser 3 500. Une ville de 30 écoles se raconte plus longuement qu'une
 * ville de 5 — c'est le corps qui nomme chacune dans son quartier.
 */
function longueurPour(nb: number): number {
  return Math.min(1800 + 40 * nb, 3500)
}
/**
 * Établissements donnés au rédacteur dans le dossier. TOUS jusqu'à ce nombre ;
 * au-delà (Paris, Marseille, Lyon), le prompt deviendrait illisible — le
 * tableau et les fiches, eux, sont bâtis par le code et les listent toutes.
 */
const DOSSIER_MAX = 80
/** Au-delà, le corps n'a pas à nommer chaque école : les fiches le font. */
const NOMMER_TOUTES_MAX = 40
/**
 * Sous ce nombre d'établissements, le guide ne découpe pas la ville en
 * quartiers : il présente les écoles une par une. Les villes de 5 à 11 fiches
 * sont entrées dans la file le 30/11/2026, quand celle des 12 et plus s'est
 * vidée — un « H3 par secteur » sur cinq adresses inventerait des secteurs.
 */
const SEUIL_QUARTIERS = 12
/** Brouillons publiés par appel de `?publier_brouillons=` sans nombre. */
const RATTRAPAGE_DEFAUT = 25

/**
 * La scène de couverture des guides de ville, imposée et non tirée.
 *
 * Mesuré le 29/09/2026 dans les générations du studio : les guides de Toulon,
 * Caen et Mulhouse ont tous tiré `welcome` + décor `interieur`, trois nuits de
 * suite — le comptoir d'accueil d'une agence. C'est cohérent pour le rédacteur
 * (l'article parle d'auto-écoles) et faux pour le lecteur : un comparatif des
 * auto-écoles d'une VILLE se reconnaît à la ville. Le modèle est l'article de
 * Reims : une voiture d'auto-école dans une rue, la cathédrale derrière.
 */
const SCENE_COUVERTURE = "driving"

function echapper(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function texteNu(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&#0?39;|&rsquo;|&#8217;/g, "'")
    .replace(/&#8212;|&mdash;/g, "—")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .trim()
}

/**
 * Les villes qui ont déjà leur guide. Un guide se reconnaît à sa catégorie
 * « villes » ou à son slug au PLURIEL (`auto-ecoles-…`, `les-auto-ecoles-de-…`),
 * les deux registres coexistant depuis mai. Le singulier n'en est pas un :
 * « auto-ecole-a-metz-bien-choisir » est un article ancien, pas un comparatif,
 * et le premier essai (21/09/2026) comptait 105 villes couvertes pour cette
 * raison — Caen, Nancy, Metz, Tours en tête.
 *
 * On compare des MOTS de slug, pas des sous-chaînes : « toul » est dans
 * « toulouse », et Toul (54) passait pour couverte par le guide de Toulouse.
 */
function villesCouvertes(posts: WPPost[], categorieId: number | null): string[][] {
  const guides = posts.filter(
    (p) =>
      (categorieId !== null && p.categories?.includes(categorieId)) ||
      /^(les-)?auto-ecoles-/.test(p.slug),
  )
  const empreintes: string[][] = []
  for (const g of guides) {
    empreintes.push(g.slug.split("-").filter(Boolean))
    empreintes.push(slugifier(texteNu(g.title.rendered)).split("-").filter(Boolean))
  }
  return empreintes
}

function contientSequence(mots: string[], sequence: string[]): boolean {
  if (sequence.length === 0 || sequence.length > mots.length) return false
  for (let i = 0; i + sequence.length <= mots.length; i++) {
    let ok = true
    for (let j = 0; j < sequence.length; j++) {
      if (mots[i + j] !== sequence[j]) { ok = false; break }
    }
    if (ok) return true
  }
  return false
}

function estCouverte(v: VilleAnnuaire, empreintes: string[][]): boolean {
  const sequence = slugifier(v.nom).split("-").filter(Boolean)
  return empreintes.some((mots) => contientSequence(mots, sequence))
}

function formatNote(f: FicheAutoEcole): string {
  return f.note !== null ? `${String(f.note).replace(".", ",")}/5 (${f.nbAvis} avis)` : "—"
}

/** « de Amiens » → « d'Amiens », « de Le Mans » → « du Mans », « de Les Sables » → « des Sables ». */
function de(nom: string): string {
  if (/^Le\s/.test(nom)) return `du ${nom.slice(3)}`
  if (/^Les\s/.test(nom)) return `des ${nom.slice(4)}`
  if (/^[AEIOUYHÀÂÉÈÊÎÔŒaeiouyh]/.test(nom)) return `d'${nom}`
  return `de ${nom}`
}

/** 61.5 → « 61,5 ». */
function nombreFr(n: number): string {
  return String(n).replace(".", ",")
}

/** Un texte coupé à la dernière phrase entière avant `max` caractères. */
function extrait(texte: string, max: number): string {
  const t = texte.replace(/\s+/g, " ").trim()
  if (t.length <= max) return t
  const coupe = t.slice(0, max)
  const fin = Math.max(coupe.lastIndexOf(". "), coupe.lastIndexOf("! "), coupe.lastIndexOf("? "))
  return fin > max * 0.5 ? coupe.slice(0, fin + 1) : `${coupe.replace(/\s+\S*$/, "")}…`
}

/** « Permis B – boîte manuelle » → « Permis B (manuelle) » : le tableau doit rester lisible. */
function libelleCourt(f: string): string {
  return f.replace(/\s*[–-]\s*boîte\s+/i, " (").replace(/^(.*\((manuelle|automatique))$/i, "$1)")
}

function financements(f: FicheAutoEcole): string[] {
  return [
    f.permisUnEuro ? "permis à 1 €/jour" : null,
    f.cpf ? (f.qualiopi ? "CPF (Qualiopi)" : "CPF") : null,
    f.aideApprentis ? "aide aux apprentis" : null,
  ].filter((x): x is string => x !== null)
}

/** Le dossier, tel que le rédacteur le lit. Tout chiffre cité vient d'ici. */
function consigne(d: DossierVille): string {
  const v = d.ville
  const top = [...d.fiches]
    .sort((a, b) => b.nbAvis - a.nbAvis || (b.note ?? 0) - (a.note ?? 0))
    .slice(0, DOSSIER_MAX)
  const lignes = [
    `GUIDE DE VILLE — ${v.nom} (${v.dept}). Ce guide est un COMPARATIF LOCAL ancré dans l'annuaire d'Auto-École Magazine. Les chiffres ci-dessous sont recensés par le magazine : ce sont des FAITS ÉTABLIS, cite-les comme tels (« selon l'annuaire d'Auto-École Magazine », « recensées par le magazine ») et NE LES METS PAS dans « verifications ».`,
    "",
    "CHIFFRES DE LA VILLE",
    `- ${d.nb} auto-écoles recensées à ${v.nom}, dont ${d.nbAgreees} avec un numéro d'agrément préfectoral connu.`,
    d.noteMoyenne !== null
      ? `- Note Google moyenne (pondérée par le nombre d'avis) : ${String(d.noteMoyenne).replace(".", ",")}/5 sur ${d.nbNotees} établissements notés, ${d.nbAvisTotal} avis cumulés ; ${d.partExcellentes} % des établissements notés sont à 4,5/5 ou plus.`
      : "- Notes Google : trop peu d'avis pour une moyenne significative.",
    d.tauxReussiteMedian !== null
      ? `- Taux de réussite au permis B (chiffres officiels, établissements ayant présenté au moins 20 candidats) : médiane ${d.tauxReussiteMedian} % sur ${d.nbAvecTaux} établissements. Les meilleurs : ${d.meilleursTaux.map((f) => `${f.nom} (${f.tauxReussiteB} %, ${f.presentationsB} présentations)`).join(" ; ")}.`
      : "- Taux de réussite au permis B : pas assez de données locales pour une médiane — ne cite aucun taux local.",
    `- ${d.nbLabelQualite} établissements portent le label qualité des écoles de conduite.`,
    `- ${d.nbPermisUnEuro} établissements sont partenaires du permis à 1 € par jour ; ${d.nbCpf} acceptent un financement CPF (organisme de formation enregistré ou certifié Qualiopi).`,
    d.nbOuvertsSamedi ? `- ${d.nbOuvertsSamedi} établissements ouvrent le samedi (horaires Google).` : null,
    `- Formations proposées (nombre d'établissements) : ${d.formations.slice(0, 10).map((f) => `${f.libelle} (${f.nb})`).join(", ")}.`,
    `- La liste complète et filtrable est sur le comparateur : ${d.urlAnnuaire}`,
    "",
    top.length === d.nb
      ? `LES ${d.nb} ÉTABLISSEMENTS DE LA VILLE, TOUS (nom — adresse — note Google — réussite B — formations — financements — avis des élèves).`
      : `LES ${top.length} ÉTABLISSEMENTS LES PLUS CONSULTÉS sur ${d.nb} (nom — adresse — note Google — réussite B — formations — financements — avis des élèves).`,
    ...top.map((f) => {
      const champs = [
        f.nom,
        f.adresse || "adresse non renseignée",
        formatNote(f),
        f.tauxReussiteB !== null && f.presentationsB >= 20 ? `réussite B ${f.tauxReussiteB} % (${f.presentationsB} présentés)` : null,
        f.formations.length ? f.formations.map(libelleCourt).join(", ") : null,
        financements(f).join(", ") || null,
        f.labelQualite ? "label qualité" : null,
        f.ouvertSamedi ? "ouvert le samedi" : null,
        f.recapAvis ? `avis : « ${extrait(f.recapAvis, 220)} »` : null,
      ]
      return `- ${champs.filter(Boolean).join(" — ")}`
    }),
    "",
    "STRUCTURE ATTENDUE DU CORPS (H2, dans cet ordre ; des H3 dedans quand c'est utile) :",
    `1. Pourquoi comparer les auto-écoles à ${v.nom} avant de s'inscrire — avec les chiffres de la ville.`,
    d.nb >= SEUIL_QUARTIERS
      ? `2. Les quartiers de ${v.nom} et leurs auto-écoles — un H3 par secteur, d'après les adresses ci-dessus. ${d.nb <= NOMMER_TOUTES_MAX ? `NOMME LES ${d.nb} ÉTABLISSEMENTS, chacun dans son secteur, avec ce qui le distingue (note, formations, financements, ce que disent ses élèves) : aucun ne doit manquer.` : "Nomme les établissements les plus représentatifs de chaque secteur."}`
      : `2. Le paysage des auto-écoles à ${v.nom} — compare les ${d.nb} établissements entre eux, en les NOMMANT TOUS : qui a la meilleure note, qui propose la boîte automatique ou la moto, qui accepte le CPF ou le permis à 1 €, qui ouvre le samedi, ce que disent leurs élèves. N'invente pas de quartiers : la ville est trop petite pour un découpage par secteur.`,
    `3. Les formules de formation disponibles à ${v.nom} — permis B, conduite accompagnée (AAC), boîte automatique, formule accélérée, moto : d'après la répartition ci-dessus.`,
    `4. Combien coûte le permis de conduire à ${v.nom} — l'annuaire n'a PAS de tarifs locaux fiables : donne les fourchettes nationales en le disant explicitement, et renvoie au comparateur pour les tarifs affichés par chaque école.`,
    `5. Comment choisir la meilleure auto-école à ${v.nom} — agrément, taux de réussite officiel, avis récents, accueil, qualification des moniteurs.`,
    `6. Financement du permis à ${v.nom} — permis à 1 € par jour (${d.nbPermisUnEuro} partenaires locaux), CPF (avec ses conditions actuelles), aides régionales et locales sans en inventer : dis où le lecteur vérifie.`,
    `7. L'examen du permis à ${v.nom} — n'invente NI centre d'examen NI délai chiffré : explique comment ils se déterminent (préfecture, plateforme RdvPermis) et où se renseigner.`,
    `8. Comparatif des auto-écoles à ${v.nom} : critères de sélection.`,
    "",
    "RÈGLES PROPRES À CE GUIDE",
    "- Ton de comparateur indépendant : le magazine ne vend aucune formation, ne recommande pas un établissement au détriment des autres ; les noms cités illustrent, ils ne classent pas.",
    `- Le magazine ajoute APRÈS ton corps un tableau des ${d.nb} établissements et une fiche détaillée pour chacun (adresse, note, taux, formations, financements, horaires) : n'écris ni tableau ni fiche par établissement, et ne recopie pas ces données ligne à ligne — compare, explique, oriente.`,
    "- Les avis des élèves cités ci-dessus sont des RÉSUMÉS : reformule-les, ne les mets jamais entre guillemets comme s'il s'agissait de citations.",
    `- Le titre commence par « Auto-école ${v.nom} (${v.dept}) » ou « Auto-écoles à ${v.nom} (${v.dept}) » et mentionne le comparatif et le nombre d'établissements (${d.nb}). Le slug sera imposé par le magazine.`,
    "- Réponse directe : le nombre d'établissements recensés, la note moyenne et ce que le lecteur trouvera.",
  ]
  return lignes.filter((l) => l !== null).join("\n")
}

/**
 * Le décor du catalogue le plus proche de la ville. Le studio n'en connaît que
 * des génériques (`paris`, `province`, `banlieue`, `rocade`, `campagne`) : on
 * prend le moins faux, et c'est la consigne ci-dessous qui nomme la vraie ville.
 * Sans ce choix, le tirage au sort pouvait envoyer un comparatif urbain sur une
 * route de campagne.
 */
function decorPourVille(nom: string): string {
  return normaliser(nom) === "paris" ? "paris" : "province"
}

/**
 * La consigne de couverture, placée en tête du prompt du studio.
 *
 * Écrite en anglais parce que le reste du prompt l'est : une consigne
 * prioritaire dans une autre langue que les blocs qu'elle doit contredire perd
 * une partie de son poids. Elle dit trois choses, dans cet ordre : la ville est
 * réelle et doit être reconnaissable, cette instruction prime sur le décor
 * générique qui suit, et la voiture d'auto-école reste le sujet.
 *
 * La dernière ligne n'est pas un doublon des règles de marque : nommer une
 * ville pousse les modèles à l'ÉCRIRE dans l'image — panneau d'entrée
 * d'agglomération, enseigne, plaque de rue. Le rappel est là pour ça.
 */
function consigneVisuelle(v: VilleAnnuaire): string {
  return [
    `Real location: the French city of ${v.nom} (department ${v.dept}).`,
    `The background MUST make ${v.nom} recognisable at a glance:`,
    "its best-known landmark, monument or distinctive local architecture,",
    "seen from a real street of that city.",
    "This location instruction overrides the generic town description given below.",
    "Foreground subject unchanged: a dual-control learner car in the street.",
    `NO readable text of any kind — in particular never write "${v.nom}"`,
    "or any place name on a sign, a plate or a shopfront.",
  ].join(" ")
}

/**
 * Demande au studio la couverture d'un guide de ville.
 *
 * Un seul endroit pour les trois réglages imposés : la chaîne complète et le
 * rattrapage (`?visuel=1`) doivent produire la MÊME image, sinon les guides
 * d'hier et ceux de demain ne se ressemblent plus.
 */
async function couvertureDeVille(v: VilleAnnuaire, formats: string[]) {
  let media = await requestImage({
    scene: SCENE_COUVERTURE,
    place: decorPourVille(v.nom),
    note: consigneVisuelle(v),
    format: formatArticle(formats),
    destination: "couverture_article",
  })
  if (!media.image_url && media.generation_id && media.status !== "error") {
    media = await attendreImage(media.generation_id)
  }
  return media
}

/**
 * Refait la couverture d'un guide DÉJÀ publié, sans toucher à son texte.
 *
 * Sert aux guides parus avant le 29/09/2026, qui portent le comptoir d'agence.
 * Le guide est retrouvé par son slug — `auto-ecoles-{ville}`, éventuellement
 * suffixé par `slugLibre()` — et non par son titre : le titre a été écrit par
 * le modèle et varie, le slug est posé par le code.
 */
async function rhabillerGuide(
  v: VilleAnnuaire,
  posts: WPPost[],
  formats: string[],
  dryRun: boolean,
) {
  const attendu = `auto-ecoles-${v.slug}`
  const guide =
    posts.find((p) => p.slug === attendu) ??
    posts.find((p) => p.slug.startsWith(`${attendu}-`))
  if (!guide) {
    return { status: "error", motif: "guide_introuvable", ville: v.nom, slug_attendu: attendu }
  }

  const media = await couvertureDeVille(v, formats)
  if (!media.image_url) {
    return {
      status: "error",
      motif: "studio_sans_image",
      ville: v.nom,
      wp_id: guide.id,
      error: media.error ?? media.reason ?? `studio : ${media.status ?? "sans réponse"}`,
    }
  }

  // En essai, on rend l'URL du studio : elle se regarde avant d'écrire quoi que
  // ce soit dans la médiathèque. C'est tout l'intérêt d'un rattrapage — juger
  // l'image AVANT de remplacer celle qui est en ligne.
  if (dryRun) {
    return { status: "ok", dry_run: true, ville: v.nom, wp_id: guide.id, slug: guide.slug, image_url: media.image_url, remplacee: false }
  }

  const extension = media.image_url.toLowerCase().includes(".png") ? "png" : "jpg"
  const mediaId = await uploadMedia(media.image_url, `${guide.slug}.${extension}`)
  if (!mediaId) {
    return { status: "error", motif: "televersement_refuse", ville: v.nom, wp_id: guide.id, image_url: media.image_url }
  }
  await updatePost(guide.id, { featured_media: mediaId })
  return {
    status: "ok",
    dry_run: false,
    ville: v.nom,
    wp_id: guide.id,
    slug: guide.slug,
    url: guide.link,
    image_url: media.image_url,
    media_id: mediaId,
    ancienne_media_id: guide.featured_media || null,
    remplacee: true,
  }
}

const DEBUT_BLOC = "<!-- aem:etablissements:debut -->"
const FIN_BLOC = "<!-- aem:etablissements:fin -->"

function triEtablissements(d: DossierVille): FicheAutoEcole[] {
  return [...d.fiches]
    .filter((f) => f.nom)
    .sort((a, b) => b.nbAvis - a.nbAvis || (b.note ?? 0) - (a.note ?? 0) || a.nom.localeCompare(b.nom, "fr"))
}

/** La fiche d'un établissement dans le guide : des données vérifiées, mises en phrases par le code. */
function ficheEtablissement(f: FicheAutoEcole, ville: string): string {
  const items: string[] = []
  items.push(
    f.note !== null
      ? `<li><strong>Note Google :</strong> ${echapper(String(f.note).replace(".", ","))}/5${f.nbAvis ? ` sur ${f.nbAvis} avis` : ""}</li>`
      : `<li><strong>Note Google :</strong> pas encore assez d'avis</li>`,
  )
  if (f.tauxReussiteB !== null && f.presentationsB >= 20) {
    items.push(`<li><strong>Réussite au permis B (chiffre officiel) :</strong> ${nombreFr(f.tauxReussiteB)} % sur ${f.presentationsB} candidats présentés</li>`)
  }
  if (f.formations.length) items.push(`<li><strong>Formations :</strong> ${echapper(f.formations.map(libelleCourt).join(", "))}</li>`)
  const fin = financements(f)
  if (fin.length) items.push(`<li><strong>Financements acceptés :</strong> ${echapper(fin.join(", "))}</li>`)
  const garanties = [
    f.labelQualite ? "label qualité des écoles de conduite" : null,
    f.garantieFinanciere ? "garantie financière (sommes versées d'avance remboursées en cas de fermeture)" : null,
    /^E\d{8,}/i.test(f.agrement) ? `agrément préfectoral ${f.agrement}` : null,
  ].filter(Boolean)
  if (garanties.length) items.push(`<li><strong>Garanties :</strong> ${echapper(garanties.join(" ; "))}</li>`)
  if (f.horaires) items.push(`<li><strong>Horaires :</strong> ${echapper(f.horaires)}</li>`)

  return [
    `<h3>${echapper(f.nom)}</h3>`,
    `<p>${echapper(f.adresse || `Auto-école à ${ville}`)}</p>`,
    `<ul>${items.join("")}</ul>`,
    f.recapAvis ? `<p><em>Ce qu'en disent ses élèves :</em> ${echapper(extrait(f.recapAvis, 380))}</p>` : "",
    `<p><a href="${echapper(f.url)}">Fiche complète ${echapper(de(f.nom))} : coordonnées, avis et demande de devis</a></p>`,
  ].filter(Boolean).join("\n")
}

/**
 * Le bloc des établissements : le tableau de TOUTES les écoles de la ville, puis
 * une fiche par école. Des données, pas de la prose — donc du code, jamais le
 * modèle, qui pourrait arrondir un chiffre.
 *
 * Jusqu'au 30/11/2026 le tableau s'arrêtait aux quinze plus consultées. Armel :
 * « si une ville a 10, 15, 20 ou 30 auto-écoles, il faut toutes les traiter ».
 * Le bloc est encadré de deux commentaires : `?enrichir=` le remplace dans les
 * guides déjà en ligne sans toucher au texte autour.
 */
function blocEtablissements(d: DossierVille): string {
  const v = d.ville
  const ecoles = triEtablissements(d)
  const tr = ecoles
    .map((f) => {
      const taux = f.tauxReussiteB !== null && f.presentationsB >= 20 ? `${nombreFr(f.tauxReussiteB)} %` : "—"
      const formations = f.formations.slice(0, 3).map(libelleCourt).join(", ") || "—"
      return `<tr><td><a href="${echapper(f.url)}">${echapper(f.nom)}</a>${f.labelQualite ? " <em>(label qualité)</em>" : ""}</td><td>${echapper(f.adresse || "—")}</td><td>${echapper(formatNote(f))}</td><td>${taux}</td><td>${echapper(formations)}</td></tr>`
    })
    .join("\n")
  return [
    DEBUT_BLOC,
    `<div class="aem-etablissements">`,
    `<h2>Les ${d.nb} auto-écoles ${echapper(de(v.nom))} recensées par Auto-École Magazine</h2>`,
    `<p>Toutes les auto-écoles ${echapper(de(v.nom))} présentes dans l'annuaire du magazine, des plus consultées aux moins connues, avec leur note Google et, quand l'établissement a présenté au moins vingt candidats, son taux de réussite officiel au permis B.</p>`,
    `<table class="aem-tableau-villes"><thead><tr><th>Établissement</th><th>Adresse</th><th>Note Google</th><th>Réussite permis B</th><th>Formations</th></tr></thead><tbody>`,
    tr,
    `</tbody></table>`,
    `<h2>Les auto-écoles ${echapper(de(v.nom))}, fiche par fiche</h2>`,
    `<p>Pour chacune des ${d.nb} écoles : ce qu'elle enseigne, comment la financer, ses garanties, ses horaires et ce qu'en disent ses élèves.</p>`,
    ...ecoles.map((f) => ficheEtablissement(f, v.nom)),
    `<p><a href="${echapper(d.urlAnnuaire)}">Comparer les ${d.nb} auto-écoles ${echapper(de(v.nom))} sur le comparateur</a> — par formation, par quartier, par note.</p>`,
    `</div>`,
    FIN_BLOC,
  ].join("\n")
}

/**
 * Remplace le bloc des établissements d'un guide déjà en ligne. Trois formes :
 * le bloc encadré (depuis le 30/11/2026), l'ancien tableau de quinze lignes
 * (septembre-novembre), ou rien — les guides de mai, écrits autrement, où le
 * bloc s'insère avant « À retenir » ou la FAQ, à défaut à la fin.
 */
function remplacerBloc(raw: string, bloc: string): { contenu: string; forme: string } {
  const i = raw.indexOf(DEBUT_BLOC)
  const j = raw.indexOf(FIN_BLOC)
  if (i !== -1 && j > i) {
    return { contenu: raw.slice(0, i) + bloc + raw.slice(j + FIN_BLOC.length), forme: "bloc" }
  }
  const ancien = /<h2>Les auto-écoles [^<]*recensées par Auto-École Magazine<\/h2>[\s\S]*?<\/table>\s*<p><a [^>]*>Voir et filtrer[\s\S]*?<\/p>/
  if (ancien.test(raw)) return { contenu: raw.replace(ancien, () => bloc), forme: "ancien_tableau" }
  const ancre = raw.search(/<h2>\s*(À retenir|Questions fréquentes)/)
  if (ancre !== -1) return { contenu: `${raw.slice(0, ancre)}${bloc}\n\n${raw.slice(ancre)}`, forme: "insere" }
  const script = raw.search(/<script type="application\/ld\+json">/)
  if (script !== -1) return { contenu: `${raw.slice(0, script)}${bloc}\n\n${raw.slice(script)}`, forme: "insere" }
  return { contenu: `${raw}\n\n${bloc}`, forme: "ajoute" }
}

/** Même assemblage que `redaction-seo`, avec le bloc des établissements entre le corps et « À retenir ». */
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
      type: /^(les-)?auto-ecoles?-/.test(p.slug) ? "guide de ville" : "article",
    }))
}

/** Un slug de guide sans le suffixe que `slugLibre()` a pu lui ajouter. */
function racineGuide(slug: string): string {
  return slug.replace(/-(2026|comparatif|guide|\d{10,})$/, "")
}

/** Les mots de la ville dans un slug de guide : « auto-ecoles-le-mans-2026 » → [le, mans]. */
function motsVilleDuSlug(slug: string): string[] {
  return racineGuide(slug).replace(/^(les-)?auto-ecoles-(de-|d-)?/, "").split("-").filter(Boolean)
}

function estGuide(p: WPPost, categorieId: number | null): boolean {
  return (categorieId !== null && !!p.categories?.includes(categorieId)) || /^(les-)?auto-ecoles-/.test(p.slug)
}

/**
 * Les guides restés en BROUILLON, et qui n'ont pas déjà un jumeau publié.
 *
 * Avant la validation automatique (30/11/2026), le verdict « relire » du hub
 * laissait le guide en brouillon, en attente d'une relecture jamais faite :
 * Amiens, Nancy, Le Havre, Nîmes… Un brouillon compte pourtant comme ville
 * couverte, donc la chaîne n'y revient jamais d'elle-même.
 *
 * Un brouillon dont la ville a déjà un guide PUBLIÉ est un doublon : on ne le
 * publie pas, deux guides de la même ville se cannibaliseraient. La ville se
 * reconnaît mot à mot, comme dans `estCouverte` — le guide publié de Nantes
 * s'appelle `auto-ecoles-nantes-guide-complet-2026`, pas `auto-ecoles-nantes`.
 */
function brouillonsEnAttente(posts: WPPost[], categorieId: number | null): WPPost[] {
  const publies = villesCouvertes(posts.filter((p) => p.status === "publish"), categorieId)
  const vus: string[][] = []
  return posts
    .filter((p) => p.status === "draft" && estGuide(p, categorieId))
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((p) => {
      const mots = motsVilleDuSlug(p.slug)
      if (mots.length === 0) return false
      if (publies.some((e) => contientSequence(e, mots))) return false
      if (vus.some((v) => v.join("-") === mots.join("-"))) return false
      vus.push(mots)
      return true
    })
}

/** Un guide déjà doté du bloc complet : le texte du titre survit aux filtres de WordPress, une classe peut-être pas. */
function dejaEnrichi(p: WPPost): boolean {
  const html = p.content?.rendered ?? ""
  return html.includes("aem-etablissements") || html.includes("fiche par fiche")
}

/**
 * La ville d'un guide, d'après son slug : la ville de l'annuaire dont le nom
 * forme la plus longue suite de mots du slug (« saint-etienne » avant
 * « etienne »). Deux homonymes se départagent par le département que porte le
 * titre — « Auto-école Saint-Denis (93) » —, à défaut par la plus fournie.
 */
function villePourGuide(p: WPPost, villes: VilleAnnuaire[]): VilleAnnuaire | null {
  const mots = racineGuide(p.slug).split("-").filter(Boolean)
  const dept = texteNu(p.title.rendered).match(/\((\d{2,3}|2A|2B)\)/i)?.[1]?.toUpperCase()
  let meilleure: VilleAnnuaire | null = null
  let longueur = 0
  for (const v of villes) {
    const seq = slugifier(v.nom).split("-").filter(Boolean)
    if (!contientSequence(mots, seq)) continue
    const bonDept = !dept || v.dept === dept
    const score = seq.length * 2 + (bonDept ? 1 : 0)
    if (score > longueur || (score === longueur && meilleure && v.nb > meilleure.nb)) {
      meilleure = v
      longueur = score
    }
  }
  return meilleure
}

/**
 * Remet le bloc complet des établissements dans les guides DÉJÀ publiés.
 *
 * Les guides parus avant le 30/11/2026 ne montrent que les quinze écoles les
 * plus consultées, sans fiche par école. Ce passage reconstruit le bloc à
 * partir de l'annuaire du jour et le substitue à l'ancien tableau — sans
 * toucher une ligne du texte rédigé, sans appeler aucun modèle. Les plus
 * grandes villes d'abord : ce sont celles où il manquait le plus d'écoles.
 */
async function enrichirGuides(posts: WPPost[], categorieId: number | null, nombre: number, dryRun: boolean) {
  const villes = await listerVilles(3)
  const guides = posts
    .filter((p) => p.status === "publish" && estGuide(p, categorieId))
    .map((p) => ({ p, v: villePourGuide(p, villes) }))
  const sansVille = guides.filter((x) => !x.v && !dejaEnrichi(x.p)).map((x) => x.p.slug)

  // UN bloc complet par ville. Paris a plusieurs guides (mai, puis septembre) :
  // y recopier 321 fiches chacun ferait du contenu dupliqué, que Google
  // pénalise. On garde le guide au slug `auto-ecoles-{ville}` s'il existe, à
  // défaut le plus récent ; une ville dont un guide est déjà enrichi est faite.
  const parVille = new Map<string, { p: WPPost; v: VilleAnnuaire }[]>()
  for (const x of guides) {
    if (!x.v) continue
    const l = parVille.get(x.v.cle) ?? []
    l.push(x as { p: WPPost; v: VilleAnnuaire })
    parVille.set(x.v.cle, l)
  }
  const aFaire: { p: WPPost; v: VilleAnnuaire }[] = []
  for (const l of parVille.values()) {
    if (l.some((x) => dejaEnrichi(x.p))) continue
    const attendu = `auto-ecoles-${l[0].v.slug}`
    l.sort((a, b) => Number(racineGuide(b.p.slug) === attendu) - Number(racineGuide(a.p.slug) === attendu) || b.p.date.localeCompare(a.p.date))
    aFaire.push(l[0])
  }
  const lot = aFaire.sort((a, b) => b.v.nb - a.v.nb).slice(0, nombre)

  const faits: { wp_id: number; slug: string; ville: string; etablissements: number; forme: string }[] = []
  const erreurs: { wp_id: number; slug: string; error: string }[] = []
  for (const { p, v } of lot) {
    try {
      const dossier = await dossierVille(v)
      if (dossier.nb < 3) {
        erreurs.push({ wp_id: p.id, slug: p.slug, error: `${v.nom} : ${dossier.nb} fiche(s), trop peu pour un bloc` })
        continue
      }
      const actuel = await getPostRaw(p.id)
      const { contenu, forme } = remplacerBloc(actuel.raw, blocEtablissements(dossier))
      if (!dryRun) await updatePost(p.id, { content: contenu })
      faits.push({ wp_id: p.id, slug: p.slug, ville: `${v.nom} (${v.dept})`, etablissements: dossier.nb, forme })
    } catch (e) {
      erreurs.push({ wp_id: p.id, slug: p.slug, error: e instanceof Error ? e.message.slice(0, 200) : String(e) })
    }
  }
  return {
    status: erreurs.length && !faits.length ? "error" : "ok",
    dry_run: dryRun,
    enrichis: faits.length,
    restants: aFaire.length - faits.length,
    detail: faits,
    sans_ville: sansVille,
    erreurs,
  }
}

async function publierBrouillons(brouillons: WPPost[], nombre: number, categorieId: number | null, dryRun: boolean) {
  const lot = brouillons.slice(0, nombre)
  if (dryRun) {
    return {
      status: "ok", dry_run: true, en_attente: brouillons.length,
      a_publier: lot.map((p) => ({ wp_id: p.id, slug: p.slug, titre: texteNu(p.title.rendered), cree_le: p.date })),
    }
  }
  const publies: { wp_id: number; slug: string; url: string }[] = []
  const erreurs: { wp_id: number; slug: string; error: string }[] = []
  for (const p of lot) {
    try {
      // La catégorie est reposée : un guide hors de « villes » n'est atteignable
      // par aucun chemin de navigation du site.
      const categories = categorieId !== null && !p.categories?.includes(categorieId)
        ? [...(p.categories ?? []).filter((c) => c !== 1), categorieId]
        : undefined
      const maj = await updatePost(p.id, { status: "publish", ...(categories ? { categories } : {}) })
      publies.push({ wp_id: p.id, slug: maj.slug, url: maj.link })
    } catch (e) {
      erreurs.push({ wp_id: p.id, slug: p.slug, error: e instanceof Error ? e.message.slice(0, 200) : String(e) })
    }
  }
  return {
    status: erreurs.length && !publies.length ? "error" : "ok",
    publies: publies.length,
    restants: brouillons.length - publies.length,
    detail: publies,
    erreurs,
  }
}

function slugLibre(voulu: string, pris: Set<string>): string {
  if (!pris.has(voulu)) return voulu
  for (const suffixe of ["-2026", "-comparatif", "-guide"]) {
    if (!pris.has(voulu + suffixe)) return voulu + suffixe
  }
  return `${voulu}-${Date.now()}`
}

export async function GET(req: Request) {
  if (req.headers.get("Authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const params = new URL(req.url).searchParams
  // `?dry_run=1` : rédaction et maillage ont lieu, rien n'est déposé ni illustré.
  const dryRun = params.get("dry_run") === "1"
  // `?ville=le-mans` (slug ou nom) : une ville précise, couverte ou non.
  const villeImposee = params.get("ville")?.trim() || undefined
  // Les villes d'outre-mer sont dans la file depuis le 30/11/2026 : la
  // stratégie est d'être présent sur toutes les villes de France, et Saint-Denis
  // de La Réunion ou Fort-de-France en font partie. `?outremer=0` les écarte.
  const outreMer = params.get("outremer") !== "0"
  // `?liste=1` : la file telle qu'elle est, sans rien rédiger. `?brief=1` : le
  // dossier de la prochaine ville, sans rien rédiger — pour lire ce que le
  // rédacteur lira.
  const seulementListe = params.get("liste") === "1"
  const seulementBrief = params.get("brief") === "1"
  // `?visuel=1` : refaire la SEULE couverture d'un guide déjà publié, sans
  // réécrire une ligne. Les guides parus avant le 29/09/2026 portent le
  // comptoir d'agence ; les reprendre entièrement coûterait six minutes de
  // modèle et changerait un texte que personne n'a demandé de changer.
  const seulementVisuel = params.get("visuel") === "1"
  // `?publier_brouillons=25` : publie les guides restés en brouillon (les plus
  // anciens d'abord), sans rien rédiger ni appeler aucun modèle.
  const rattrapage = params.get("publier_brouillons")
  // `?enrichir=50` : remet le bloc complet des établissements (toutes les
  // écoles, une fiche chacune) dans les guides déjà publiés. Sans modèle.
  const enrichir = params.get("enrichir")

  try {
    // La liste WordPress est ce qui dit quelles villes ont DÉJÀ leur guide.
    // Illisible, elle ne doit pas se taire : toutes les villes paraîtraient
    // libres et la chaîne réécrirait Paris. Ici, contrairement à
    // `redaction-seo`, un échec de lecture arrête tout.
    let posts: WPPost[]
    try {
      posts = await listAllPosts("publish,draft")
    } catch (e) {
      return Response.json(
        { status: "error", step: "lecture_wordpress", error: e instanceof Error ? e.message.slice(0, 200) : "liste WordPress illisible" },
        { status: 502 },
      )
    }
    if (posts.length === 0) {
      return Response.json({ status: "error", step: "lecture_wordpress", error: "WordPress a rendu zéro article : on ne peut pas savoir quelles villes sont couvertes." }, { status: 502 })
    }
    const [villes, categorieId] = await Promise.all([
      listerVilles(),
      findOrCreateCategory(CATEGORIE).catch(() => null as number | null),
    ])
    const empreintes = villesCouvertes(posts, categorieId)
    const file = villes.filter((v) => (outreMer || !v.outreMer) && !estCouverte(v, empreintes))
    const brouillons = brouillonsEnAttente(posts, categorieId)

    if (enrichir !== null) {
      const n = Number.parseInt(enrichir, 10)
      return Response.json(await enrichirGuides(posts, categorieId, Number.isFinite(n) && n > 0 ? n : RATTRAPAGE_DEFAUT, dryRun))
    }

    if (rattrapage !== null) {
      const n = Number.parseInt(rattrapage, 10)
      return Response.json(await publierBrouillons(brouillons, Number.isFinite(n) && n > 0 ? n : RATTRAPAGE_DEFAUT, categorieId, dryRun))
    }

    if (seulementListe) {
      return Response.json({
        status: "ok",
        villes_eligibles: villes.length,
        couvertes: villes.filter((v) => estCouverte(v, empreintes)).map((v) => `${v.nom} (${v.dept})`),
        // Couvertes au sens de la file, mais invisibles sur le site.
        brouillons: brouillons.map((p) => p.slug),
        file: file.map((v) => `${v.nom} (${v.dept}) : ${v.nb}`),
      })
    }

    let ville: VilleAnnuaire | undefined
    let dossier: DossierVille | undefined
    const tropMinces: string[] = []
    if (villeImposee) {
      const cle = normaliser(villeImposee)
      ville = villes.find((v) => normaliser(v.nom) === cle || v.slug === villeImposee || v.cle.startsWith(`${cle}|`))
      if (!ville) {
        return Response.json({ status: "error", error: `Ville inconnue de l'annuaire ou sous ${MIN_AUTO_ECOLES} fiches : « ${villeImposee} ».` }, { status: 404 })
      }
      dossier = await dossierVille(ville)
      if (dossier.nb < MIN_AUTO_ECOLES) {
        return Response.json({ status: "error", error: `${ville.nom} : ${dossier.nb} fiches, sous le minimum de ${MIN_AUTO_ECOLES}.` }, { status: 409 })
      }
    } else {
      // Le compte de `listerVilles` est brut ; le dossier filtre le département
      // et les doublons Google. Une ville peut donc tomber sous le minimum au
      // moment du dossier — et, en tête de file, elle bloquait toutes les nuits
      // suivantes sur la même erreur. On passe à la suivante.
      for (const candidate of file.slice(0, 10)) {
        const d = await dossierVille(candidate)
        if (d.nb >= MIN_AUTO_ECOLES) { ville = candidate; dossier = d; break }
        tropMinces.push(`${candidate.nom} (${candidate.dept}) : ${d.nb}`)
      }
      if (!ville || !dossier) {
        // Ne plus se taire : une file vide arrête la stratégie des villes, et
        // pendant tout novembre 2026 personne ne l'a su.
        console.error(`[cron/guide-ville] file vide — ${brouillons.length} guide(s) en brouillon`)
        return Response.json({
          status: "ok", publie: false, motif: "file_vide",
          message: file.length
            ? `Les ${tropMinces.length} premières villes de la file sont sous ${MIN_AUTO_ECOLES} fiches une fois dédoublonnées.`
            : `Toutes les villes de ${MIN_AUTO_ECOLES} fiches ou plus ont leur guide.`,
          brouillons_en_attente: brouillons.length,
          trop_minces: tropMinces,
        })
      }
    }
    const brief = consigne(dossier)
    if (seulementBrief) {
      return Response.json({ status: "ok", ville: ville.nom, dept: ville.dept, deja_couverte: estCouverte(ville, empreintes), restantes: file.length, trop_minces: tropMinces, brief })
    }

    // Le hub n'est requis qu'à partir d'ici : la file et le dossier se lisent
    // sans lui, y compris depuis un poste qui n'a pas ses secrets.
    if (!isCromeConfigured()) {
      return Response.json({ status: "error", error: "CROME_INGEST_URL / CROME_INGEST_SECRET absents" }, { status: 500 })
    }
    const { scenes, formats } = await fetchCatalogue()

    if (seulementVisuel) {
      return Response.json(await rhabillerGuide(ville, posts, formats, dryRun))
    }

    const titres = posts.map((p) => texteNu(p.title.rendered)).slice(0, 200)

    const rendu = await requestArticle({
      sujet: `Auto-école ${ville.nom} (${ville.dept}) : comparatif des ${dossier.nb} établissements recensés en 2026`,
      mot_cle: `auto école ${ville.nom.toLowerCase()}`,
      note: brief,
      titres_existants: titres.slice(0, 60),
      longueur: longueurPour(dossier.nb),
      scenes,
    })
    if (rendu.error || !rendu.article || !rendu.publication) {
      return Response.json({ status: "error", step: "crome_redaction", ville: ville.nom, error: rendu.error ?? rendu.reason }, { status: 502 })
    }
    const article = rendu.article
    const verdict = rendu.publication
    // Validation automatique (30/11/2026) : voir `lib/seo/validation`.
    const statut = statutDePublication(verdict)

    // Maillage du corps par le hub : vers les autres guides de ville d'abord
    // (le type le dit au modèle), et vers les articles de fond du magazine.
    const maillage = await maillerArticle({
      article: { titre: article.titre, contenu: article.corps_html, format: "html" },
      candidats: candidatsMaillage(posts),
    })
    if (maillage.ok && maillage.contenu) article.corps_html = maillage.contenu
    const rapportMaillage = {
      liens: maillage.liens?.length ?? 0,
      cibles: (maillage.liens ?? []).map((l) => l.url),
      ecartes: maillage.ecartes?.length ?? 0,
      motif: maillage.motif ?? maillage.error ?? null,
    }

    const slugsPris = new Set(posts.map((p) => p.slug))
    const slug = slugLibre(`auto-ecoles-${ville.slug}`, slugsPris)
    const contenu = assembler(article, blocEtablissements(dossier), rendu.jsonld ?? [])

    if (dryRun) {
      return Response.json({
        status: "ok", dry_run: true, publie: false,
        ville: ville.nom, dept: ville.dept, restantes: file.length,
        titre: article.titre, slug,
        statut_conseille: verdict.statut_conseille, motif: verdict.motif,
        bloquants: verdict.bloquants, mineurs: verdict.mineurs,
        scene: article.scene_visuel || null,
        maillage: rapportMaillage,
        longueur_html: contenu.length, nb_faq: article.faq?.length ?? 0,
        etablissements: dossier.nb,
        // Le HTML entier : un essai sert à juger l'article, pas seulement à
        // savoir qu'il existe.
        contenu,
      })
    }

    // La couverture, non bloquante — même reprise qu'en `redaction-seo`, à une
    // différence près : ici la scène n'est PAS celle que le rédacteur propose.
    //
    // Mesuré le 29/09/2026 dans les générations du studio : les guides de
    // Toulon, Caen et Mulhouse ont tous tiré `welcome` + décor `interieur`,
    // trois nuits de suite — le comptoir d'accueil d'une agence. C'est logique
    // du point de vue du rédacteur (l'article parle d'auto-écoles) et faux du
    // point de vue du lecteur : un comparatif des auto-écoles d'une VILLE se
    // reconnaît à la ville, pas à un guichet interchangeable. Le modèle reste
    // l'article de Reims — une voiture d'auto-école dans une rue de Reims, la
    // cathédrale derrière.
    //
    // D'où trois réglages imposés plutôt que tirés : la scène `driving` (une
    // voiture d'auto-école en circulation), le décor urbain, et surtout une
    // consigne en tête de prompt qui nomme la ville réelle. Le catalogue du
    // studio ne connaît que des décors génériques — « ville de province »,
    // « Paris » — donc sans cette consigne aucune image ne peut être « Caen ».
    let imageUrl: string | null = null
    let mediaId: number | undefined
    let imageErreur: string | undefined
    const decorVille = decorPourVille(ville.nom)
    const media = await couvertureDeVille(ville, formats)
    if (media.image_url) {
      imageUrl = media.image_url
      const extension = media.image_url.toLowerCase().includes(".png") ? "png" : "jpg"
      const id = await uploadMedia(media.image_url, `${slug}.${extension}`)
      if (id) mediaId = id
      else imageErreur = "médiathèque WordPress : téléversement refusé"
    } else {
      imageErreur = media.error ?? media.reason ?? `studio : ${media.status ?? "sans réponse"}`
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
      ville: ville.nom, dept: ville.dept,
      etablissements: dossier.nb,
      restantes: Math.max(file.length - 1, 0),
      wp_id: depose.id, url: depose.link, titre: article.titre,
      statut_conseille: verdict.statut_conseille, motif: verdict.motif,
      bloquants: verdict.bloquants, mineurs: verdict.mineurs,
      // Ce que le rédacteur PROPOSAIT comme scène, et ce qui a réellement été
      // demandé au studio. Les deux, parce qu'ils divergent volontairement
      // depuis le 29/09 : garder la trace de la proposition dit quand le
      // catalogue de scènes cesserait d'être le bon endroit pour trancher.
      scene_proposee: article.scene_visuel || null,
      couverture: { scene: "driving", place: decorVille, ville: ville.nom },
      maillage: rapportMaillage,
      jsonld_conserve: (depose.content?.rendered ?? "").includes("application/ld+json"),
      image_url: imageUrl,
      image_error: mediaId ? undefined : imageErreur,
      alerte_relecture: statut === "publish" ? "sans objet (article publié)" : rendu.alerte?.envoyee ? "Telegram, envoyée par le hub" : `NON ENVOYÉE — ${rendu.alerte?.erreur ?? "le hub n'a pas alerté"}`,
    })
  } catch (err) {
    console.error("[cron/guide-ville]", err instanceof Error ? err.message : err)
    return Response.json({ status: "error", error: err instanceof Error ? err.message : "Erreur guide de ville" }, { status: 500 })
  }
}
