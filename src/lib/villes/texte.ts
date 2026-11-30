// Petits outils de texte partagés par les pages de ville (guides, prix du permis).

export function echapper(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

export function texteNu(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&#0?39;|&rsquo;|&#8217;/g, "'")
    .replace(/&#8212;|&mdash;/g, "—")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .trim()
}

export function contientSequence(mots: string[], sequence: string[]): boolean {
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

/** « de Amiens » → « d'Amiens », « de Le Mans » → « du Mans », « de Les Sables » → « des Sables ». */
export function de(nom: string): string {
  if (/^Le\s/.test(nom)) return `du ${nom.slice(3)}`
  if (/^Les\s/.test(nom)) return `des ${nom.slice(4)}`
  if (/^[AEIOUYHÀÂÉÈÊÎÔŒaeiouyh]/.test(nom)) return `d'${nom}`
  return `de ${nom}`
}

/** 61.5 → « 61,5 ». */
export function nombreFr(n: number): string {
  return String(n).replace(".", ",")
}

/** Un texte coupé à la dernière phrase entière avant `max` caractères. */
export function extrait(texte: string, max: number): string {
  const t = texte.replace(/\s+/g, " ").trim()
  if (t.length <= max) return t
  const coupe = t.slice(0, max)
  const fin = Math.max(coupe.lastIndexOf(". "), coupe.lastIndexOf("! "), coupe.lastIndexOf("? "))
  return fin > max * 0.5 ? coupe.slice(0, fin + 1) : `${coupe.replace(/\s+\S*$/, "")}…`
}
