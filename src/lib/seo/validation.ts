import type { VerdictPublication } from "@/lib/crome/client"

// La validation des articles SEO : automatique depuis le 30/11/2026.
//
// Jusque-là, un article dont le hub rendait « relire » partait en BROUILLON et
// attendait une relecture humaine qui n'est jamais venue. Mesuré le 30/11/2026
// sur le site : 103 guides de ville publiés pour 219 villes éligibles, et les
// plus grandes — Amiens, Nancy, Le Havre, Nîmes, Aix-en-Provence, Besançon —
// toutes en brouillon, donc invisibles pour Google. Pire, un brouillon compte
// comme « ville couverte » : la file s'est vidée vers le 8 novembre et la
// chaîne ne rédige plus rien depuis, en répondant « file_vide » chaque nuit.
//
// Demande d'Armel : « valide automatiquement les demandes pour le SEO ». Le
// verdict du hub reste calculé et rapporté (motif, bloquants, mineurs) : il
// renseigne, il ne retient plus. `LOU_VALIDATION_AUTO=0` rétablit l'ancienne
// règle — le brouillon dès que le hub dit « relire ».

export function validationAutomatique(): boolean {
  return process.env.LOU_VALIDATION_AUTO !== "0"
}

export function statutDePublication(verdict: VerdictPublication): "publish" | "draft" {
  if (verdict.statut_conseille === "publier") return "publish"
  return validationAutomatique() ? "publish" : "draft"
}
