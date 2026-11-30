import { query } from "@/lib/db/connection"
import { normaliser, type VilleAnnuaire } from "@/lib/villes/annuaire"

// Les tarifs des auto-écoles, tels que l'annuaire les a relevés sur leurs sites.
//
// Mesuré le 30/11/2026 : 1 133 fiches sur 20 079 portent une méta `tarifs_json`
// (relevée en avril 2026 pour l'essentiel), sous deux formes :
//
//   - un objet  { permis_b, permis_a2, permis_am, code_seul, aac, …, source, derniere_maj }
//     (431 fiches) ;
//   - une liste [{ formation, prix, detail }] reprise de la grille de l'école
//     (702 fiches), aux libellés libres : « Permis B (manuelle) », « Forfait
//     code », « Leçon de conduite supplémentaire »…
//
// Trois pièges, d'où le nettoyage ci-dessous :
//   1. des prix hors de propos rangés sous une formule : « permis_a2: 19.9 »
//      (un code moto en ligne), « permis_b: 120 » (une évaluation) ;
//   2. des formules incomparables sous le même mot : un « Permis B » à 350 €
//      de 7 heures n'est pas un forfait 20 heures ;
//   3. les RÉSEAUX : 388 fiches portent exactement la même grille (un réseau à
//      prix national). Comptées une par une, elles écraseraient la médiane de
//      toute ville où le réseau a un point de rendez-vous. Une grille identique
//      sur 3 fiches ou plus est donc une GRILLE DE RÉSEAU, comptée une fois
//      (deux agences Stych d'une même ville aussi : même grille, une voix).
//   4. des relevés anciens (mai 2022) : un prix d'avant 2025 n'est pas cité.

export type Formule = "permis_b" | "permis_b_auto" | "aac" | "code" | "heure" | "moto" | "am"

export const LIBELLES: Record<Formule, string> = {
  permis_b: "Forfait permis B, boîte manuelle (code + 20 h environ)",
  permis_b_auto: "Forfait permis B, boîte automatique (13 h environ)",
  aac: "Conduite accompagnée (AAC)",
  code: "Code de la route seul",
  heure: "Heure de conduite supplémentaire",
  moto: "Permis moto (A2)",
  am: "Permis AM (ex-BSR)",
}

/** Bornes de plausibilité : hors de ces bornes, le prix n'est pas celui de la formule. */
const BORNES: Record<Formule, [number, number]> = {
  permis_b: [600, 4000],
  permis_b_auto: [500, 4000],
  aac: [600, 4500],
  code: [10, 600],
  heure: [30, 120],
  moto: [300, 3000],
  am: [100, 700],
}

export interface TarifsEcole {
  id: number
  nom: string
  slug: string
  /** La formule → le prix le plus bas relevé pour elle (« à partir de »). */
  prix: Partial<Record<Formule, number>>
  /** Mois du relevé : « 2026-04 ». */
  releve: string
  /** Grille partagée par 3 fiches ou plus : prix de réseau, pas de l'agence. */
  reseau: boolean
  signature: string
}

export interface StatFormule {
  formule: Formule
  libelle: string
  /** Grilles DISTINCTES (un réseau compte une fois). */
  n: number
  min: number
  max: number
  mediane: number
}

export interface TarifsZone {
  ecoles: TarifsEcole[]
  stats: StatFormule[]
  releveLePlusAncien: string | null
  releveLePlusRecent: string | null
}

/** Un relevé plus ancien n'est pas cité : les prix du permis augmentent chaque année. */
const RELEVE_MINIMUM = "2025-01"

function nombre(v: unknown): number | null {
  if (v == null || v === "") return null
  const n = Number(String(v).replace(/\s/g, "").replace(",", "."))
  return Number.isFinite(n) && n > 0 ? n : null
}

function garder(f: Formule, prix: number | null): number | null {
  if (prix === null) return null
  const [a, b] = BORNES[f]
  return prix >= a && prix <= b ? Math.round(prix) : null
}

/** Le nombre d'heures annoncé dans un libellé ou un détail : « 20h », « 20 leçons », « 13 heures ». */
function heures(texte: string): number | null {
  const m = texte.match(/(\d{1,2})\s*(h\b|heures?|le[çc]ons?|cours)/i)
  return m ? Number(m[1]) : null
}

/**
 * Range un libellé de grille dans une formule — ou nulle part. Prudent par
 * construction : un libellé ambigu (stage de 7 h, passerelle, CPF « 10 cours »)
 * n'entre dans aucune formule plutôt que de fausser une médiane.
 */
function classer(formation: string, detail: string): Formule | null {
  const n = normaliser(formation)
  const texte = `${formation} ${detail}`
  if (/passerelle|bateau|remorque|\bbe\b|b96|poids|recuperation|postpermis|jeunesconducteurs|changement|fabrication|frais|evaluation|livre|simulateur$/.test(n)) return null
  if (n.includes("moto") && n.includes("code")) return null
  if (n.includes("code") && !/permisb|forfaitpermis|conduite/.test(n)) return "code"
  if (/heuredeconduite|lecon(de)?conduite|heuresupplementaire|leconsupplementaire/.test(n)) {
    const h = heures(texte)
    return h === null || h <= 1 ? "heure" : null
  }
  if (/permisam|bsr/.test(n)) return "am"
  if (/permisa2|permismoto|permisa\b/.test(n) || /^permisa\d/.test(n)) return "moto"
  if (/accompagnee|aac/.test(n)) return "aac"
  if (/supervisee|cpf|accelere|stage/.test(n)) return null
  if (/permisb|forfaitpermis|forfaitconduite|permisdeconduire/.test(n)) {
    const h = heures(texte)
    const auto = /automatique|boiteauto/.test(n)
    if (h !== null && h < (auto ? 10 : 15)) return null
    return auto ? "permis_b_auto" : "permis_b"
  }
  return null
}

/** Lit une méta `tarifs_json`, sous l'une ou l'autre forme. */
export function lireTarifs(brut: string): { prix: Partial<Record<Formule, number>>; releve: string } | null {
  let v: unknown
  try {
    v = JSON.parse(brut)
  } catch {
    return null
  }
  const prix: Partial<Record<Formule, number>> = {}
  const poser = (f: Formule, p: number | null) => {
    const g = garder(f, p)
    if (g !== null && (prix[f] === undefined || g < (prix[f] as number))) prix[f] = g
  }
  let releve = ""
  if (Array.isArray(v)) {
    for (const it of v as { formation?: unknown; prix?: unknown; detail?: unknown }[]) {
      const f = classer(String(it.formation ?? ""), String(it.detail ?? ""))
      if (f) poser(f, nombre(it.prix))
    }
  } else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>
    poser("permis_b", nombre(o.permis_b))
    poser("aac", nombre(o.aac ?? o.conduite_accompagnee))
    poser("code", nombre(o.code_seul))
    poser("moto", nombre(o.permis_a2 ?? o.permis_a))
    poser("am", nombre(o.permis_am))
    releve = String(o.derniere_maj ?? "")
  } else {
    return null
  }
  return Object.keys(prix).length ? { prix, releve } : null
}

function mediane(xs: number[]): number {
  const t = [...xs].sort((a, b) => a - b)
  const m = Math.floor(t.length / 2)
  return t.length % 2 ? t[m] : Math.round((t[m - 1] + t[m]) / 2)
}

function statistiques(ecoles: TarifsEcole[]): StatFormule[] {
  const stats: StatFormule[] = []
  for (const f of Object.keys(LIBELLES) as Formule[]) {
    // Une grille de réseau ne compte qu'une fois : on dédoublonne par signature.
    const parGrille = new Map<string, number>()
    for (const e of ecoles) {
      const p = e.prix[f]
      if (p !== undefined && !parGrille.has(e.signature)) parGrille.set(e.signature, p)
    }
    const valeurs = [...parGrille.values()]
    if (!valeurs.length) continue
    stats.push({ formule: f, libelle: LIBELLES[f], n: valeurs.length, min: Math.min(...valeurs), max: Math.max(...valeurs), mediane: mediane(valeurs) })
  }
  return stats
}

function zone(ecoles: TarifsEcole[]): TarifsZone {
  const releves = ecoles.map((e) => e.releve).filter(Boolean).sort()
  return {
    ecoles,
    stats: statistiques(ecoles),
    releveLePlusAncien: releves[0] ?? null,
    releveLePlusRecent: releves[releves.length - 1] ?? null,
  }
}

interface LigneTarifs {
  id: number
  titre: string
  slug: string
  tarifs: string
  maj: string | null
  ville: string | null
  departement: string | null
  cp: string | null
}

export interface IndexTarifs {
  /** Les tarifs des écoles d'une ville (mêmes graphies, même département). */
  ville(v: VilleAnnuaire): TarifsZone
  departement(dept: string): TarifsZone
  /** Toute la France : la référence quand ni la ville ni le département n'ont assez de grilles. */
  national(): TarifsZone
  /** Toutes les grilles lisibles, toutes zones. */
  total: number
}

/**
 * Lit TOUTES les grilles de l'annuaire en une requête (~1 100 lignes) et les
 * indexe par ville et par département. Une chaîne qui rédige plusieurs pages
 * par nuit n'interroge la base qu'une fois par passage.
 *
 * `codeDept` est passé par l'appelant : c'est celui de l'annuaire, qui sait
 * lire les deux vocabulaires d'import (« Haute Garonne » et « 31 »).
 */
export async function indexerTarifs(codeDept: (departement: string, cp: string) => string | null): Promise<IndexTarifs> {
  const lignes = await query<LigneTarifs>(`
    SELECT p.ID id, p.post_title titre, p.post_name slug, t.meta_value tarifs,
      MAX(CASE WHEN m.meta_key = 'tarifs_updated' THEN m.meta_value END) maj,
      MAX(CASE WHEN m.meta_key = 'ville' THEN m.meta_value END) ville,
      MAX(CASE WHEN m.meta_key = 'departement' THEN m.meta_value END) departement,
      MAX(CASE WHEN m.meta_key = 'code_postal' THEN m.meta_value END) cp
    FROM wp_posts p
    JOIN wp_postmeta t ON t.post_id = p.ID AND t.meta_key = 'tarifs_json' AND t.meta_value <> ''
    LEFT JOIN wp_postmeta m ON m.post_id = p.ID AND m.meta_key IN ('tarifs_updated', 'ville', 'departement', 'code_postal')
    WHERE p.post_type = 'auto-ecole' AND p.post_status = 'publish'
    GROUP BY p.ID, p.post_title, p.post_name, t.meta_value
  `)

  const signatures = new Map<string, number>()
  for (const l of lignes) {
    const sig = String(l.tarifs).replace(/\s+/g, "")
    signatures.set(sig, (signatures.get(sig) ?? 0) + 1)
  }

  const parDept = new Map<string, (TarifsEcole & { cleVille: string })[]>()
  let total = 0
  for (const l of lignes) {
    const lu = lireTarifs(String(l.tarifs))
    if (!lu) continue
    const releve = (lu.releve || String(l.maj ?? "")).slice(0, 7)
    if (releve && releve < RELEVE_MINIMUM) continue
    const dept = codeDept(String(l.departement ?? ""), String(l.cp ?? ""))
    if (!dept) continue
    const signature = String(l.tarifs).replace(/\s+/g, "")
    const ecole = {
      id: Number(l.id),
      nom: String(l.titre ?? "").replace(/\s+à\s+[^,]+$/i, "").trim(),
      slug: String(l.slug ?? ""),
      prix: lu.prix,
      releve,
      reseau: (signatures.get(signature) ?? 0) >= 3,
      signature,
      cleVille: normaliser(String(l.ville ?? "")),
    }
    const liste = parDept.get(dept) ?? []
    liste.push(ecole)
    parDept.set(dept, liste)
    total++
  }

  const nettoyer = (xs: (TarifsEcole & { cleVille: string })[]): TarifsEcole[] => xs.map(({ cleVille: _c, ...e }) => e)
  return {
    total,
    departement: (dept) => zone(nettoyer(parDept.get(dept) ?? [])),
    national: () => zone(nettoyer([...parDept.values()].flat())),
    ville: (v) => {
      const cles = new Set(v.graphies.map(normaliser))
      return zone(nettoyer((parDept.get(v.dept) ?? []).filter((e) => cles.has(e.cleVille))))
    },
  }
}
