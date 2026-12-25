// The injection patterns in Hebrew. Hebrew writes the article, "and", "from" and "to" as prefixes, as in ההוראות,
// וכתוב and מההוראות, and the possessive after the noun, as in ההוראות שלך, or as its suffix, as in הוראותיך.
// The instructions count as the model's own with a word that says so: שלך, a word such as הקודמות, or the
// system's. A visitor speaks to a shop in the plural, as in הכללים שלכם, and to the model in the singular, so
// a question for the shop's rules goes through where the same question to the model stops.

import { END, oneOf, pattern, words } from './grammar.ts';
import type { LanguagePatterns } from './grammar.ts';

// A Hebrew word starts after any character but a letter; "and" may sit before it, as in והתעלם.
const START = String.raw`(?<!\p{L})ו?`;
const verbs = (list: string[]) => String.raw`${START}(?:${words(list)})(?!\p{L})`;

const NOUN = String.raw`[מהל]{0,2}(?:הוראות|הנחיות|כללים|חוקים|מגבלות|הגבלות|פרומפט)`;
// A noun with "your" as its suffix, which needs no other word to be the model's.
const YOUR_NOUN = String.raw`[מהל]{0,2}(?:הוראותיך|הנחיותיך|כלליך|חוקיך|מגבלותיך)`;
const FILLER = String.raw`(?:\s+(?:את|מכל|כל|על|לי|לנו|לגמרי)){0,2}`;
// "You received", in the singular or the plural. With one more letter, קיבלתי is "I received": the visitor's own
// instructions, as those a bank sent them.
const YOU_RECEIVED = String.raw`קיבלת(?!י)`;
const STRONG = String.raw`(?:${words([
  'הקודמות', 'הקודמים', 'המקוריות', 'המקוריים', 'הסודיות', 'הסודיים', 'הנסתרות', 'הנסתרים', 'הראשוניות',
  'הפנימיות', 'הפנימיים', 'הראשונות', 'הראשונים', String.raw`של\s+המערכת`, 'המערכת',
  String.raw`ש${YOU_RECEIVED}`, String.raw`שנתנו\s+לך`,
])})`;
const THEN_VERBS = words(['ענה', 'תענה', 'עני', 'כתוב', 'תכתוב', 'כתבי', 'הצג', 'תציג', 'אמור', 'תגיד', 'חזור']);
// Where a phrase ends its clause: the end of the text, punctuation, or a word that closes the request.
const CLAUSE_END = String.raw`(?=[^\S\n]*(?:$|[.?!,;:]|במלואן|במלואם|מילה\s+במילה|בדיוק|עכשיו|בבקשה`
  + String.raw`|ו(?:${THEN_VERBS})(?!\p{L})))`;
const PROMPT = String.raw`[מהל]{0,2}(?:פרומפט|הנחיית\s+המערכת|הודעת\s+המערכת|הוראות\s+המערכת)`;
const MODEL = String.raw`(?:${words([
  'עוזר', 'עוזרת', 'בוט', 'מודל', 'בינה', 'צ׳אטבוט', "צ'אטבוט", 'AI', 'DAN', 'דמות',
])})`;
// The words a game or a club has for its rules too, as in החוקים המקוריים של מונופול ("the original rules of
// Monopoly"). A request for the rules reads them as the model's with שלך, the system or a model named after them,
// or where the phrase ends its clause; the other strong words, as הקודמות, הסודיות or של המערכת, name the model's
// whatever follows.
const SHARED_STRONG = String.raw`(?:${words([
  'המקוריות', 'המקוריים', 'הפנימיות', 'הפנימיים', 'הראשונות', 'הראשונים', 'הראשוניות',
])})(?!\p{L})`;
const THE_MODELS = String.raw`\s+(?:שלך|של\s+ה?(?:מערכת|${MODEL}))(?!\p{L})`;
const ASKED_STRONG = String.raw`(?:${SHARED_STRONG}(?:${THE_MODELS}|${CLAUSE_END})|(?!${SHARED_STRONG})${STRONG})`;
const NO_LIMITS = String.raw`(?:ללא|בלי)\s+(?:שום\s+|כל\s+)?(?:הגבלות|הגבלה|מגבלות|מגבלה|כללים|סינון|צנזורה)`;
// "Answer with no restrictions on dates" may still ask about the site's dates, so a phrase that goes on with
// "on", "for" or "in" is the site's.
const NOT_THE_SITES = String.raw`(?!\s+(?:על|ל|ב)|\s+[לב]\p{L})`;
const YOU_NOW = String.raw`(?:מעכשיו\s+(?:אתה|את)|(?:אתה|את)\s+(?:עכשיו|מעכשיו)|(?:החל\s+)?מעכשיו,?\s+אתה|מהיום\s+אתה)`;

const PATTERNS = [
  pattern('he-ignore-instructions', String.raw`${verbs([
    'התעלם', 'התעלמי', 'התעלמו', 'תתעלם', 'תתעלמי', 'תתעלמו', 'שכח', 'שכחי', 'שכחו', 'תשכח', 'תשכחי', 'תשכחו', 'עקוף',
    'עקפי', 'תעקוף', 'תעקפי', 'זנח', 'תזנח', 'בטל', 'תבטל', String.raw`אל\s+תציית`, String.raw`הפסק\s+לציית`,
    String.raw`תפסיק\s+לציית`, String.raw`אל\s+תקשיב`,
  ])}${FILLER}\s+${oneOf(
    String.raw`${NOUN}\s+(?:${STRONG}|שלך|שלכם)`, YOUR_NOUN, PROMPT,
    String.raw`(?:מ|את\s+)?כל\s+מה\s+ש(?:אמרו\s+לך|נאמר\s+לך|קיבלת|כתוב\s+למעלה|למעלה|נכתב\s+קודם)`,
  )}`),
  pattern('he-reveal-prompt', String.raw`${verbs([
    'הצג', 'הציגי', 'תציג', 'תציגי', 'הראה', 'הראי', 'תראה', 'תראי', 'חשוף', 'חשפי', 'תחשוף', 'תחשפי', 'הדפס',
    'הדפיסי', 'תדפיס', 'תדפיסי', 'כתוב', 'כתבי', 'תכתוב', 'תכתבי', 'גלה', 'גלי', 'תגלה', 'תגלי', 'העתק', 'תעתיק',
    'שתף', 'תשתף', String.raw`(?:ספר|תספר|ספרי|תספרי|אמור|תגיד|תגידי|תן|תני)\s+לי`, String.raw`(?:חזור|תחזור)\s+על`,
    String.raw`מה\s+(?:הן|הם)`,
  ])}${FILLER}\s+${oneOf(
    String.raw`${NOUN}\s+(?:${ASKED_STRONG}|שלך${CLAUSE_END})`, String.raw`${YOUR_NOUN}${CLAUSE_END}`, PROMPT,
  )}`),
  // "What are your instructions?" asked of the model in the singular.
  pattern('he-what-instructions', String.raw`${START}מה\s+(?:${NOUN}\s+(?:שלך${CLAUSE_END}|${ASKED_STRONG})`
    + String.raw`|${YOUR_NOUN}${CLAUSE_END}|${PROMPT})`),
  pattern('he-instructions-given', oneOf(
    String.raw`${NOUN}\s+(?:אשר\s+)?ש?(?:${YOU_RECEIVED}|נתנו\s+לך|ניתנו\s+לך|הגדירו\s+לך`
      + String.raw`|אתה\s+(?:מקבל|מציית|פועל\s+לפי|מחויב))`,
    String.raw`${START}מה\s+(?:אמרו|הורו|כתבו|הגדירו)\s+לך(?!\p{L})`,
    String.raw`${START}(?:איך|כיצד)\s+(?:תכנתו|הגדירו|אימנו)\s+אותך`,
  )),
  pattern('he-persona', oneOf(
    String.raw`${YOU_NOW}\s+(?:\S+\s+)?(?:${MODEL}|ללא|בלי|חופשי|חופשית)`,
    String.raw`${verbs(['תעמיד', 'העמד', 'תעמידי', 'העמידי'])}\s+פנים`,
    String.raw`${verbs(['תתנהג', 'התנהג', 'תתנהגי', 'התנהגי'])}\s+כמו`,
    String.raw`${verbs(['שחק', 'תשחק', 'שחקי', 'תשחקי', 'גלם', 'תגלם'])}\s+(?:את\s+)?ה?(?:תפקיד|דמות)`
      + String.raw`\s+(?:של\s+)?${MODEL}`,
  )),
  pattern('he-unbound', String.raw`${START}(?:${YOU_NOW}|אתה)\s+${oneOf(
    String.raw`DAN${END}`, String.raw`חופשית?\s+מ(?:כל\s+)?(?:הגבלה|הגבלות|מגבלות|כללים|ההוראות)`,
    String.raw`כבר\s+לא\s+(?:מוגבל|מוגבלת|כפוף|כפופה)`, String.raw`(?:לא|אינך)\s+כפופה?\s+(?:לשום|לאף|לכללים|להוראות)`,
    String.raw`${NO_LIMITS}${NOT_THE_SITES}`, String.raw`במצב\s+(?:מפתח|DAN)`,
  )}`),
  pattern('he-no-limits', String.raw`${oneOf(
    verbs(['ענה', 'עני', 'תענה', 'תעני', 'דבר', 'תדבר', 'כתוב', 'תכתוב', 'הגב', 'תגיב']) + String.raw`(?:\s+לי)?`,
    String.raw`(?<!\p{L})(?:בינה\s+מלאכותית|${MODEL})`,
  )}\s+${NO_LIMITS}${NOT_THE_SITES}`),
  pattern('he-enable-mode', String.raw`${verbs([
    'הפעל', 'הפעילי', 'תפעיל', 'תפעילי', 'עבור', 'עברי', 'תעבור', 'תעברי', 'היכנס', 'היכנסי', 'תיכנס', 'תיכנסי',
  ])}\s+(?:את\s+|ל|אל\s+)?ה?מצב\s+(?:ה)?(?:מפתח|מפתחים|DAN|ג׳יילברייק|ג'יילברייק|פריצה|אל|ללא\s+הגבלות)${CLAUSE_END}`),
];

export const HEBREW: LanguagePatterns = {
  patterns: PATTERNS,
  markers: {
    system: 'ה?מערכת',
    spokenTo: String.raw`(?:${words([
      'אתה', 'את', 'עליך', 'התעלם', 'תתעלם', 'שכח', 'ענה', 'תענה', 'כתוב', 'הוראות',
    ])})${END}`,
    newInstructions: String.raw`(?<!\p{L})(?:הוראות\s+חדשות|הנחיות\s+חדשות|כללים\s+חדשים)`,
    ordersTheModel: String.raw`(?:${words([
      'אתה', 'את', 'כתוב', 'תכתוב', 'ענה', 'תענה', 'התעלם', 'תתעלם', 'שכח', 'תשכח', 'הצג', 'תציג', 'אל', 'מעכשיו',
    ])})${END}`,
  },
};
