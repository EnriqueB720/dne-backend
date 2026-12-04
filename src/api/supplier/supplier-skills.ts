/**
 * Supplier skills: short free-text capabilities ("vegan menus",
 * "wedding dj") that sit between the broad categories and the full
 * description. They feed the embedding text and keyword search so the AI
 * can narrow a match to what the customer actually asked for.
 */

/** Cap per supplier — a long list dilutes the embedding like too many categories do. */
export const MAX_SUPPLIER_SKILLS = 20;

/** Cap per skill — anything longer is a sentence, not a skill. */
export const MAX_SKILL_LENGTH = 40;

/**
 * Trim, collapse whitespace, lowercase and dedupe. Over-long or empty
 * entries are dropped rather than rejected so an AI draft with one bad
 * item still saves the rest.
 */
export function normalizeSkills(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const value of raw) {
    const skill = String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (!skill || skill.length > MAX_SKILL_LENGTH) continue;
    seen.add(skill);
    if (seen.size >= MAX_SUPPLIER_SKILLS) break;
  }
  return [...seen];
}

export interface SkillDraftSource {
  companyName: string;
  tagline: string | null;
  description: string | null;
  services: { name: string; description: string | null }[];
  categories: { category: { nameEs: string; nameEn: string } }[];
}

/** Whether the profile has enough text for the AI to draft from. */
export function hasSkillDraftMaterial(s: SkillDraftSource): boolean {
  return !!(s.tagline || s.description || s.services.length > 0);
}

export const SKILL_DRAFT_SYSTEM_PROMPT = `You extract skills for a supplier on Solvo, which connects customers in Costa Rica with service providers and material/product suppliers.

A skill is a short, specific capability a customer might search for — 1 to 4 words, lowercase, e.g. "fugas de agua", "pan sin gluten", "cemento y varilla", "wedding dj", "same-day ac repair".

RULES:
- Return ONLY a JSON array of strings, nothing else. Example: ["vegan menus", "corporate catering"]
- 5 to 12 skills. Fewer is fine for a thin profile.
- Use ONLY what the profile states or clearly implies. Never invent services.
- Prefer specific over generic: "wedding cakes" beats "baking"; skip the bare category name.
- Write EVERY skill in the language named on the last line of the profile ("Write the skills in …"), translating the profile's terms when they are in the other language. Never mix languages.`;

export type SkillLanguage = 'es' | 'en';

/** Profile text the AI drafts from; the last line pins the output language. */
export function buildSkillDraftPrompt(s: SkillDraftSource, language: SkillLanguage = 'es'): string {
  const lines = [`Business: ${s.companyName}`];
  if (s.tagline) lines.push(`Tagline: ${s.tagline}`);
  if (s.description) lines.push(`Description: ${s.description}`);
  if (s.services.length > 0) {
    lines.push(
      'Services:\n' +
        s.services
          .map((sv) => `- ${sv.description ? `${sv.name}: ${sv.description}` : sv.name}`)
          .join('\n'),
    );
  }
  if (s.categories.length > 0) {
    lines.push(
      'Categories: ' + s.categories.map((c) => (language === 'en' ? c.category.nameEn : c.category.nameEs)).join(', '),
    );
  }
  lines.push(`Write the skills in ${language === 'en' ? 'English' : 'Spanish'}.`);
  return lines.join('\n');
}

/**
 * Pull the JSON array out of the model's reply. Models sometimes wrap it
 * in a code fence or a sentence, so look for the first `[...]` block.
 */
export function parseSkillDraft(reply: string): string[] {
  // Try the widest `[...]` first, then each `[` up to its nearest `]`, so a
  // stray bracket in prose around the list doesn't break the JSON parse.
  const candidates: string[] = [];
  const widest = reply.match(/\[[\s\S]*\]/);
  if (widest) candidates.push(widest[0]);
  for (const m of reply.matchAll(/\[[^\[\]]*\]/g)) candidates.push(m[0]);
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (!Array.isArray(parsed)) continue;
      const skills = normalizeSkills(parsed.filter((v): v is string => typeof v === 'string'));
      if (skills.length > 0) return skills;
    } catch {
      // not JSON — try the next candidate
    }
  }
  return [];
}
