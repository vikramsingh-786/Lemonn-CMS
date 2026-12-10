/**
 * Company names as the research steps compare them. Pure (no database), so any step can use it.
 */

/** Words that don't distinguish companies ("Infosys Limited" = "Infosys Ltd." = "Infosys"). */
const SUFFIXES = new Set(
  "limited ltd pvt private inc incorporated corporation corp plc llp".split(" "),
);

/** A company name as names are compared: lower-case, "&" as "and", no suffixes or punctuation. */
export function normalizeCompany(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((w) => w && !SUFFIXES.has(w));
  if (words[0] === "the" && words.length > 1) words.shift();
  return words.join(" ");
}
