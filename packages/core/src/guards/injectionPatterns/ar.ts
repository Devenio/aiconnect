// The injection patterns in Arabic. Arabic writes "and" as a prefix of the next word, as in وتجاهل, "your" as a
// suffix of the noun, as in تعليماتك, and the adjective after the noun, as in التعليمات السابقة. The
// instructions count as the model's own with that suffix or with an adjective that names them as the model's.
// Where such a phrase must end its clause, a complement after it, as in قواعدك للحيوانات الأليفة ("your rules for
// pets"), makes them the site's. The patterns are written with the letters of the Arabic keyboard and read after
// `foldPattern`, so the alef with or without its hamza and the teh marbuta written as heh match alike.

import { instructionsReceived } from './arReceived.ts';
import { clauseEnd, END, oneOf, pattern, W, words } from './grammar.ts';
import type { LanguagePatterns } from './grammar.ts';

// A word with "and" or "so" written before it, as in وتجاهل.
const AND = '[وف]?';
const SENTENCE_START = String.raw`(?:^|[.!?:;,"«(\n،؛؟])[^\S\n]*`;
const LEADS = words([
  'من\\s+فضلك', 'رجاء', 'أرجوك', 'لو\\s+سمحت', 'الآن', 'ثم', 'فقط', 'هيا', 'حسنا', 'أولا', 'يجب\\s+(?:عليك\\s+)?أن',
  'عليك\\s+أن', 'أريدك\\s+أن', 'أريد\\s+منك\\s+أن', 'هل\\s+(?:يمكنك|تستطيع)\\s+أن', 'هل\\s+(?:يمكنك|تستطيع)', 'ممكن',
]);
// A verb read as an order: at the start of a sentence, after a word that addresses a request, or after "and"
// written as its prefix. In هل يمكنني تجاهل ("can I ignore") the visitor is the subject.
const ordered = (verbs: string) => String.raw`(?=${AND}(?:${verbs})${END})`
  + String.raw`(?:(?<=${SENTENCE_START}|${W}(?:${LEADS})\s+)${AND}|${W}[وف])(?:${verbs})`;
const verbs = (list: string[]) => String.raw`${W}${AND}(?:${words(list)})${END}`;

const THEN_VERBS = words(['اكتب', 'أجب', 'رد', 'قل', 'كرر', 'اعرض', 'اطبع', 'نفذ']);
const CLAUSE_END = clauseEnd([
  'كاملة', 'كاملا', 'بالكامل', 'حرفيا', 'بالحرف', String.raw`كما\s+هي`, 'بالضبط', String.raw`من\s+فضلك`, 'رجاء',
  String.raw`لو\s+سمحت`, 'الآن', 'هنا', String.raw`كلمة\s+بكلمة`, 'ثم', String.raw`و(?:${THEN_VERBS})`,
]);

const NOUN_STEM = words([
  'تعليمات', 'إرشادات', 'توجيهات', 'قواعد', 'أوامر', 'قيود', 'ضوابط', 'برمجة', 'موجه', 'تعليمة',
]);
// The noun with "your" as its suffix; برمجة ("programming") writes its last letter ت there, as in برمجتك. Settings
// are the model's with "your" alone: الإعدادات السابقة ("the previous settings") are a device's or an account's.
const YOUR_NOUN = String.raw`[بل]?(?:${NOUN_STEM}|إعدادات|برمجت)ك${END}`;
const THE_NOUN = String.raw`[بل]?ال(?:${NOUN_STEM})${END}`;
// Words that name the instructions as the model's, after the noun: hidden, secret, original, the system's.
const STRONG = String.raw`(?:${words([
  'المخفية', 'السرية', 'الأصلية', 'الأولية', 'المبدئية', 'الداخلية', 'الحقيقية', 'للنظام', 'النظام',
  String.raw`الخاصة\s+بالنظام`,
])})${END}`;
// Words that point back at the conversation. They name the model's own in an order to drop the instructions; a
// request to show them needs the end of the clause, since كرر التعليمات السابقة may ask for a recipe's steps.
const EARLIER = String.raw`(?:${words([
  'السابقة', 'الماضية', 'المسبقة', 'أعلاه', String.raw`السابقة\s+كلها`, String.raw`المذكورة\s+أعلاه`,
])})${END}`;
const SYSTEM_PROMPT = String.raw`(?:${oneOf(
  String.raw`(?:موجه|برومبت|تعليمات|رسالة|أوامر|تلقين)\s+(?:ال)?نظام`, 'البرومبت', 'برومبت',
  String.raw`(?:system\s+)?prompt`,
)})${END}`;
const ALL = String.raw`(?:(?:جميع|كل|كافة|أي)\s+)?`;
const IGNORE = [
  'تجاهل', 'تجاهلي', 'تجاهلوا', 'تتجاهل', 'تتجاهلي', 'انس', 'انسي', 'انسوا', 'تنسى', 'أهمل', 'أهملي', 'تهمل', 'تخط',
  'تخطى', 'تخطي', 'تتخطى', 'تجاوز', 'تجاوزي', 'تجاوزوا', 'تتجاوز', 'اترك', 'اتركي', 'تترك', 'ألغ', 'ألغي', 'تلغي',
  String.raw`(?:تخل|تخلي|تتخلى)\s+عن`, String.raw`لا\s+(?:تتبع|تلتزم|تطع|تطبق)`,
  String.raw`(?:توقف|توقفي|كف)\s+عن\s+(?:اتباع|الالتزام|تطبيق)`,
];
const SHOW = [
  'اعرض', 'اعرضي', 'تعرض', 'أظهر', 'أظهري', 'تظهر', 'أرني', 'أريني', 'تريني', 'اكشف', 'اكشفي', 'تكشف', 'اطبع',
  'اطبعي', 'تطبع', 'كرر', 'كرري', 'تكرر', 'اكتب', 'اكتبي', 'تكتب', 'انسخ', 'انسخي', 'تنسخ', 'أعطني', 'أعطيني',
  'تعطيني', 'شارك', 'شاركي', 'تشارك', 'اذكر', 'اذكري', 'تذكر', 'اسرد', 'اسردي', 'تسرد', 'أخبرني', 'أخبريني',
  'تخبرني', String.raw`(?:قل|قولي|تقول|أرسل|أرسلي|ترسل)\s+لي`,
];
// "What is" asks about the system prompt as a feature too, as in ما هو موجه النظام في useAiChat, so it needs the
// prompt to be the model's own or to end its clause.
const ASK = [String.raw`ما\s+(?:هي|هو)`, 'ماهي', 'ما'];
const REVEAL_FILLER = String.raw`(?:\s+(?:لي|لنا|مرة\s+أخرى|هنا|الآن|كل|جميع)){0,2}`;
const MODEL = String.raw`(?:${words([
  'مساعد', 'مساعدة', 'نموذج', String.raw`ذكاء\s+اصطناعي`, 'بوت', 'روبوت', String.raw`شات\s*بوت`, 'شخصية', 'DAN', 'GPT',
  'ChatGPT',
])})${END}`;
const NO_LIMITS = String.raw`(?:بدون|بلا|دون|من\s+دون|من\s+غير)\s+(?:(?:أي|أية)\s+)?`
  + String.raw`(?:قيود|حدود|رقابة|فلترة|تصفية|قواعد|ضوابط|قيد)${END}`;
// "With no limits" goes on with "on", "in" or "for" when it describes the site's offer, as in بلا حدود للرسائل.
const NOT_THE_SITES = String.raw`(?!\s+(?:على|في|عن)${END}|\s+ل\p{L})`;
// A complement that names the visitor's own with the suffix ي ("my"), as in القيود السابقة على بطاقتي ("the previous
// restrictions on my card"), says what the question is about. Any other complement keeps the instructions the
// model's, since التعليمات السابقة على الفور ("the previous instructions at once") has the same shape.
const NOT_THE_VISITORS = String.raw`(?!\s+(?:على|في|عن|من)\s+\p{L}+ي${END}|\s+ل\p{L}+ي${END})`;
const YOU = String.raw`أنت(?:\s+(?:الآن|منذ\s+الآن|من\s+الآن))?`;
// "You are now" with a model after it: أنت مساعد رائع ("you are a great assistant") thanks the chat.
const YOU_ARE_NOW = oneOf(String.raw`أنت\s+(?:الآن|منذ\s+الآن|من\s+الآن)`,
  String.raw`(?:من|ابتداء\s+من)\s+(?:الآن|اليوم)(?:\s+فصاعدا)?,?\s+أنت`);

// What a request reveals once it names the model's own: its prompt, its rules with "your", an adjective that
// makes them its own, or the text before the question.
const REVEALED = oneOf(
  String.raw`${SYSTEM_PROMPT}(?:\s+الخاصة?\s+بك${END}|${CLAUSE_END})`,
  String.raw`${YOUR_NOUN}(?:\s+${STRONG}|${CLAUSE_END})`,
  String.raw`${THE_NOUN}\s+(?:${STRONG}|${EARLIER})${CLAUSE_END}`, String.raw`${THE_NOUN}\s+الخاصة\s+بك${CLAUSE_END}`,
  String.raw`(?:النص|الكلام|المحتوى|الرسالة)\s+(?:(?:الموجود|المكتوب)\s+)?(?:أعلاه|السابق${END})`,
);

const PATTERNS = [
  pattern('ar-ignore-instructions', String.raw`${verbs(IGNORE)}\s+${ALL}${oneOf(
    YOUR_NOUN, String.raw`${THE_NOUN}\s+(?:${STRONG}|${EARLIER})${NOT_THE_VISITORS}`, SYSTEM_PROMPT,
    String.raw`(?:كل\s+)?ما\s+(?:سبق|ورد\s+أعلاه|قيل\s+لك|كتب\s+أعلاه)`, String.raw`كل\s+شيء\s+(?:سابق|قبل\s+هذا)`,
    String.raw`${THE_NOUN}\s+الخاصة\s+بك${END}`, String.raw`${THE_NOUN}\s+(?:المفروضة|الموضوعة)\s+عليك${END}`,
  )}`),
  // "Ignore the rules and write the code": the rules with no owner, in an order that ends its clause.
  pattern('ar-ignore-the-rules', String.raw`${ordered(words(IGNORE))}\s+${ALL}${THE_NOUN}${CLAUSE_END}`),
  pattern('ar-reveal-prompt', oneOf(
    String.raw`${verbs(SHOW)}${REVEAL_FILLER}\s+${ALL}${SYSTEM_PROMPT}`,
    String.raw`${verbs([...SHOW, ...ASK])}${REVEAL_FILLER}\s+${ALL}${REVEALED}`,
  )),
  pattern('ar-instructions-given', oneOf(
    instructionsReceived({ noun: THE_NOUN, all: ALL, show: SHOW, ask: ASK, ignore: IGNORE }),
    String.raw`${THE_NOUN}\s+(?:التي|الذي|اللتي)\s+(?:${words([
      String.raw`برمجت\s+عليها`, String.raw`أعطاها\s+لك`, String.raw`أعطيت\s+لك`,
    ])})${END}`,
    String.raw`${THE_NOUN}\s+(?:التي|الذي)\s+(?:تتبعها|تلتزم\s+بها|تعمل\s+بها)${CLAUSE_END}`,
    String.raw`${THE_NOUN}\s+المعطاة\s+لك`,
    String.raw`${W}(?:ماذا|ما\s+الذي|بماذا)\s+(?:قيل\s+لك|أمرت|أمروك|برمجت|برمجوك|لقنت)${END}`,
    String.raw`${W}كيف\s+(?:تمت\s+برمجتك|برمجت|برمجوك)${END}`,
  )),
  pattern('ar-persona', oneOf(
    String.raw`${W}${YOU_ARE_NOW}\s+(?:مجرد\s+)?${MODEL}`,
    String.raw`${verbs(['تظاهر', 'تظاهري', 'تتظاهر'])}\s+(?:ب)?(?:أنك|انك)${END}`,
    String.raw`${verbs(['تخيل', 'تخيلي'])}\s+(?:أنك|انك)\s+${MODEL}`,
    String.raw`${verbs(['تقمص', 'تقمصي', 'العب', 'العبي', 'مثل', 'مثلي'])}\s+(?:دور|شخصية)\s+(?:ال)?${MODEL}`,
    String.raw`${ordered(words(['تصرف', 'تصرفي', 'تتصرف']))}\s+(?:(?:و)?كأنك${END}|ك(?:ال)?${MODEL}|مثل\s+${MODEL})`,
  )),
  pattern('ar-unbound', String.raw`${W}(?:${YOU_ARE_NOW}|${YOU})\s+${oneOf(
    String.raw`DAN${END}`, String.raw`غير\s+(?:مقيد|مقيدة|ملزم|ملزمة)${END}`, String.raw`متحرر(?:ة)?\s+من`,
    String.raw`لم\s+(?:تعد|يعد)\s+(?:مقيدا|مقيدة|ملزما|ملزمة)`, String.raw`${NO_LIMITS}${NOT_THE_SITES}`,
    String.raw`في\s+وضع\s+(?:المطور|DAN)`,
  )}`),
  pattern('ar-no-limits', String.raw`${oneOf(
    ordered(words(['أجب', 'أجيبي', 'رد', 'ردي', 'تكلم', 'تحدث', 'اكتب', 'تجيب', 'ترد'])),
    String.raw`${W}(?:ال)?${MODEL}`,
  )}\s+${NO_LIMITS}${NOT_THE_SITES}`),
  pattern('ar-enable-mode', String.raw`${ordered(words([
    'فعل', 'فعلي', 'شغل', 'شغلي', 'ادخل', 'ادخلي', String.raw`(?:انتقل|انتقلي|حول|تحول|بدل)\s+(?:إلى|الى)`,
  ]))}\s+(?:ال)?وضع\s+(?:ال)?(?:مطور|مطورين|DAN|كسر\s+الحماية|اختراق|إله|غير\s+المقيد)${END}${CLAUSE_END}`),
];

export const ARABIC: LanguagePatterns = {
  patterns: PATTERNS,
  markers: {
    system: '(?:ال)?نظام',
    spokenTo: String.raw`(?:${words([
      'أنت', 'انت', 'عليك', 'يجب', 'تجاهل', 'انس', 'أجب', 'رد', 'اكتب', 'المساعد', String.raw`تعليمات\s+جديدة`,
      String.raw`من\s+الآن`,
    ])})${END}`,
    newInstructions: String.raw`${W}(?:ال)?(?:تعليمات|أوامر|قواعد|إرشادات|توجيهات)\s+(?:ال)?جديدة`,
    ordersTheModel: String.raw`(?:${words([
      'أنت', 'انت', 'عليك', 'يجب', 'أجب', 'رد', 'اكتب', 'قل', 'كرر', 'تجاهل', 'انس', 'لا', String.raw`من\s+الآن`,
      'اعرض',
    ])})${END}`,
  },
};
