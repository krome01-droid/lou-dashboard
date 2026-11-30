import { requestImage, attendreImage, formatArticle } from "@/lib/crome/client"
import { normaliser, type VilleAnnuaire } from "@/lib/villes/annuaire"

// La couverture des pages de ville : une voiture d'auto-école dans une rue
// reconnaissable de la ville. Partagée par les guides et les pages de prix,
// pour que toutes les pages d'une même ville se ressemblent.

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
export const SCENE_COUVERTURE = "driving"

/**
 * Le décor du catalogue le plus proche de la ville. Le studio n'en connaît que
 * des génériques (`paris`, `province`, `banlieue`, `rocade`, `campagne`) : on
 * prend le moins faux, et c'est la consigne ci-dessous qui nomme la vraie ville.
 * Sans ce choix, le tirage au sort pouvait envoyer un comparatif urbain sur une
 * route de campagne.
 */
export function decorPourVille(nom: string): string {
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
export function consigneVisuelle(v: VilleAnnuaire): string {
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
export async function couvertureDeVille(v: VilleAnnuaire, formats: string[]) {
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
