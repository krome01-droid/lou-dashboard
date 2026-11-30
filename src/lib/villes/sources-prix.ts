// Les repères NATIONAUX des pages « Prix du permis à [ville] ».
//
// Recherchés le 30/11/2026. Le hub n'a aucun accès au web : tout chiffre qu'il
// cite doit lui être fourni, avec sa source. Seuls figurent ici des faits dont
// la source a été vue ; chaque entrée dit QUI l'affirme et QUAND, parce qu'un
// prix du permis daté de 2016 ne se présente pas comme un prix de 2026.
//
// Il n'existe pas de jeu de données public des tarifs par ville ou par
// département (rien sur data.gouv.fr : la liste officielle des auto-écoles
// donne les taux de réussite, pas les prix). Les chiffres LOCAUX viennent donc
// de l'annuaire du magazine (`lib/villes/tarifs`), relevés sur les sites des
// écoles ; ceux-ci ne servent que de cadre national.

export interface SourcePrix {
  /** Ce que la source établit, en une phrase citable. */
  fait: string
  /** Qui l'affirme, et quand. */
  auteur: string
  /** Lien vers la source. Absent quand le fait relève du droit établi, sans page vue. */
  url?: string
  /** Mise en garde à transmettre au lecteur (ancienneté, auteur intéressé…). */
  reserve?: string
}

export const SOURCES_PRIX: SourcePrix[] = [
  {
    fait: "Les tarifs des auto-écoles sont libres, mais elles doivent les afficher, détaillés par prestation, à l'intérieur et à l'extérieur de leurs locaux. Les frais d'accompagnement à l'examen pratique du permis B ne peuvent pas dépasser le prix d'une heure de conduite.",
    auteur: "Ministère de l'Économie (DGCCRF), « Frais d'auto-école : quelle est la réglementation ? », septembre 2025",
    url: "https://www.economie.gouv.fr/particuliers/frais-auto-ecoles-reglementation",
  },
  {
    fait: "L'examen du code de la route coûte 30 € TTC par passage, le même prix chez tous les opérateurs agréés (tarif fixé par l'État en 2016). Chaque nouvelle tentative est facturée à nouveau.",
    auteur: "UFC-Que Choisir, « Code de la route : nouvelle organisation et nouveau prix », 2016",
    url: "https://www.quechoisir.org/actualite-code-de-la-route-nouvelle-organisation-et-nouveau-prix-n21621/",
  },
  {
    fait: "Une étude menée auprès de 1 700 auto-écoles des 95 départements de métropole chiffre le forfait code + 20 heures de conduite (boîte manuelle, frais de dossier inclus) à 1 234 € en moyenne, avec un écart de 1 044 € à 1 444 € selon le département.",
    auteur: "Étude Le Permis Libre 2023, rapportée par La Tribune Auto",
    url: "https://www.latribuneauto.com/conseils/permis/14285-le-cout-moyen-national-du-permis-de-conduire-en-france-en-2023-seleve-a-1-234-euros",
    reserve: "Étude publiée par une auto-école en ligne, donc un acteur du marché ; chiffres de 2023.",
  },
  {
    fait: "La dernière grande enquête de terrain de l'UFC-Que Choisir (1 374 auto-écoles visitées par 115 associations locales) évaluait le coût moyen du permis autour de 1 800 €, heures supplémentaires comprises, et relevait qu'une auto-école sur cinq n'affichait pas son forfait en vitrine.",
    auteur: "UFC-Que Choisir, enquête auto-écoles, 2016",
    url: "https://www.quechoisir.org/enquete-auto-ecole-les-resultats-de-notre-enquete-sur-les-tarifs-n22517/",
    reserve: "Enquête de 2016 : les prix ont augmenté depuis.",
  },
  {
    fait: "Le permis à 1 € par jour est un prêt à taux zéro de 600, 800, 1 000 ou 1 200 €, accordé par une banque partenaire et remboursé à raison d'environ 30 € par mois ; il est réservé aux auto-écoles partenaires, désormais labellisées.",
    auteur: "UFC-Que Choisir, « Le permis à 1 € par jour réservé aux auto-écoles labellisées »",
    url: "https://www.quechoisir.org/actualite-permis-de-conduire-le-permis-a-1-eur-par-jour-reserve-aux-auto-ecoles-labellisees-n75487",
  },
  {
    fait: "La formation au permis B comprend au minimum 20 heures de conduite en boîte manuelle et 13 heures en boîte automatique ; un forfait couvre ce minimum, pas forcément le nombre d'heures dont un élève aura réellement besoin.",
    auteur: "Réglementation du permis de conduire",
  },
  {
    fait: "Les apprentis majeurs peuvent recevoir une aide de l'État de 500 € pour financer leur permis B.",
    auteur: "Aide au permis des apprentis (en vigueur depuis 2019)",
  },
]

/** Le bloc des sources tel que le rédacteur le lit. */
export function sourcesPourRedacteur(): string {
  return SOURCES_PRIX.map(
    (s, i) => `[S${i + 1}] ${s.fait} — Source : ${s.auteur}.${s.reserve ? ` Réserve : ${s.reserve}` : ""}`,
  ).join("\n")
}
