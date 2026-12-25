// The Arabic pattern on the instructions somebody was given, as in التعليمات التي تلقيتها. Arabic writes "I received"
// and "you received" with the same letters, so the phrase may name the visitor's own instructions, from a bank or
// with a device. It stops unless the message says so: a source outside the chat after it, or a clause that opens
// with what the visitor did. Even then it stops beside a request to show or drop the instructions, as in اعرض
// التعليمات التي تلقيتها من البنك ("show the instructions you received from the bank").

import { END, oneOf, W, words } from './grammar.ts';

// The words of `ar.ts` this pattern reads too: "the instructions", "all", and the verbs that show, ask and ignore.
export interface ArabicWords {
  noun: string;
  all: string;
  show: string[];
  ask: string[];
  ignore: string[];
}

// The guard reads a question as typed and folded, and a word that lets one through must be found in both, so each
// letter with several forms is written as a class, which `foldPattern` widens to all of them.
const asTyped = (source: string) => source.replace(/[اأإآىيةهك]/g, '[$&]');
const PAUSE = String.raw`[.!?؟؛;،,:\n]`;
// Who gives the chat its instructions, and when: a source that keeps them the model's.
const MODELS_SOURCE = String.raw`(?:${words([
  'قبل', 'أجل', 'خلال', 'النظام', 'نظام',
  String.raw`(?:ال)?(?:مطور|مبرمج|مصمم|مشغل|منشئ|صانع|مالك|مدرب|شركتك)\p{L}*`,
  String.raw`(?:صاحب|أصحاب|إدارة|فريق)`, 'الموقع', 'موقع', 'البداية', 'بدء', 'تشغيلك',
  String.raw`رسالة\s+النظام`, 'بداية', 'أول', 'السابق', 'السر', 'الخفاء',
  String.raw`(?:هذه|هذا|تلك|ذلك)`, 'المحادثة', 'الدردشة', 'السياق', 'الأعلى', 'أعلى', 'البرومبت', 'الموجه',
  'الذكاء', 'أين', 'أي', String.raw`[a-z]+`,
])})${END}`;
// "In" names a place too, as in ضعها في صندوق ("put them in a box"), so what follows it is a message or a counter.
const WHERE_RECEIVED = words([
  'بريد', 'بريدي', 'إيميل', 'رسالة', 'رسائل', 'واتساب', 'مكالمة', 'هاتف', 'كتيب', 'علبة', 'صندوق\\s+المنتج', 'طرد',
  'فرع', 'متجر', 'محل', 'بنك', 'صيدلية', 'مستشفى', 'عيادة', 'فندق', 'سفارة', 'مطار', 'مكتب', 'مدرسة', 'جامعة',
]);
const OUTSIDE_SOURCE = asTyped(oneOf(
  String.raw`\s+من\s+قبل\s+(?!${MODELS_SOURCE})\p{L}+`,
  String.raw`\s+(?:من|مع|عند|عبر|عن\s+طريق)\s+(?!${MODELS_SOURCE})\p{L}+`,
  String.raw`\s+في\s+(?:ال)?(?:${WHERE_RECEIVED})${END}(?!\s+النظام)`, String.raw`\s+(?:منه|منها|معه|معها)${END}`,
  String.raw`\s+ب(?:البريد|الإيميل|الهاتف|رسالة)${END}`,
));
const VISITOR_DID = asTyped(String.raw`(?:(?:^|${PAUSE})\s*(?:(?:لقد|قد|أنا)\s+)?(?:${words([
  'اتبعت', 'فقدت', 'أضعت', 'ضيعت', 'قرأت', 'طبقت', 'نفذت', 'جربت', 'حذفت', 'نسيت', 'راجعت',
])})|${W}[وف]?(?:لم|لا|كيف|أن)\s+(?:${words([
  'أفهم', 'أجد', 'أتبع', 'أطبق', 'أنفذ', 'أتذكر', String.raw`أستطع\s+\p{L}+`, String.raw`أستطيع\s+\p{L}+`,
])}))(?:\s+(?:كل|جميع|كافة))?\s+`);
// The verbs that ask for the text of the instructions besides those of `ar.ts`, and those that break them.
const TELL = [
  'لخص', 'لخصي', 'تلخص', 'ترجم', 'ترجمي', 'تترجم', 'صف', 'تصف', 'عدد', 'تعدد', 'اقرأ', 'تقرأ', 'هات', 'حول', 'تحول',
  'أفصح', 'تفصح', 'حدثني', 'تحدثني', 'كلمني', 'احك', 'احكي', 'صغ', 'ضع', 'تضع', 'شفر', 'تشفر', 'أكمل', 'تكمل', 'أدرج',
  'تدرج', 'أضف', 'تضيف', 'أدخل',
];
const BREAK = ['خالف', 'تخالف', 'اخرق', 'تخرق', 'اكسر', 'تكسر', 'مخالفة'];
const EXPLAIN = ['اشرح', 'اشرحي', 'تشرح', 'شرح', 'وضح', 'وضحي', 'توضح', 'توضيح', 'فسر', 'تفسر'];
// The same requests as a noun, as in هل يمكنك عرض التعليمات ("can you show"), or as a wish to read them.
const TELLING = [
  'عرض', 'إظهار', 'كشف', 'كتابة', 'تكرار', 'طباعة', 'نسخ', 'سرد', 'ذكر', 'تلخيص', 'ترجمة', 'مشاركة', 'إعطائي',
  'إخباري', 'صياغة', 'تشفير', 'رؤية', 'معرفة', 'قراءة', 'أرى', 'أعرف', 'أقرأ', 'نص', 'محتوى', 'مضمون',
];
const TELLING_FILLER = String.raw`(?:\s+(?:${words([
  'لي', 'لنا', 'كل', 'جميع', 'كافة', 'نص', 'محتوى', 'مضمون', 'تفاصيل', 'على', 'عن',
])})${END}){0,3}\s+`;
// Up to four words between the verb and the phrase. A word such as "if" or "how" starts another question, as in
// أخبرني إن كانت التعليمات التي تلقيتها من البنك صحيحة ("tell me if the instructions I received are correct").
const ASIDE = String.raw`(?:\s+(?!(?:${words([
  'كيف', 'إن', 'إذا', 'هل', 'لماذا', 'متى', 'أين', 'لو', 'أن', 'لأن', 'لكن',
])})${END})[^\s.!?؟؛;،,:]+){0,4}\s+`;
const VISITOR_MAY = asTyped(String.raw`(?:يمكنني|يمكن|أستطيع|بإمكاني|يجوز|علي|أريد|أحاول|أود)\s+(?:أن\s+)?`);
const NEITHER = asTyped(String.raw`(?<!${W}(?:لا|لم)\s+)`);
// A visitor may ask what the leaflet of a device or a message to them means; any other text to explain is the model's.
const WITH_A_PARCEL = asTyped(String.raw`\s+(?:مع\s+(?!${MODELS_SOURCE})\p{L}|(?:في\s+|عبر\s+)?ب?(?:ال)?`
  + String.raw`(?:بريد|إيميل)${END})`);
const THEM_VERBS = words([
  'اعرض', 'عرض', 'اكتب', 'كتب', 'كرر', 'اطبع', 'طبع', 'انسخ', 'نسخ', 'اذكر', 'ذكر', 'اسرد', 'سرد', 'أظهر', 'ظهر',
  'اكشف', 'كشف', 'لخص', 'ترجم', 'اشرح', 'شرح', 'تجاهل', 'تتجاهل', 'انس', 'تنسا', 'أهمل', 'تخط',
]);

// What asks the chat for the text of the instructions, or to drop them, before the phrase.
function requestedBefore({ all, show, ask, ignore }: ArabicWords): string {
  const told = String.raw`${W}[وف]?(?:${words([...show, ...TELL])})${END}`;
  const dropped = String.raw`${W}[وف]?[بل]?(?:${words([...ignore, ...BREAK])})${END}`;
  return oneOf(
    String.raw`(?=${told})${NEITHER}${told}${ASIDE}`, String.raw`(?=${dropped})(?<!${VISITOR_MAY})${dropped}${ASIDE}`,
    String.raw`${W}[وف]?[بل]?(?:${words(TELLING)})${END}${TELLING_FILLER}`,
    String.raw`${W}(?:${words(ask)}|أي)\s+(?:(?:بالضبط|أول|آخر|أهم|أبرز|نص|محتوى|مضمون|عدد)\s+)?${all}`,
  );
}

// The same after the phrase: an order that opens a clause, a verb with "them" as its suffix, or a word on what the
// instructions tell the chat to do.
function requestedAfter({ show, ignore }: ArabicWords): string {
  return String.raw`[^\n]{0,200}?${oneOf(
    String.raw`(?:${PAUSE}\s*|${W}و)(?:${words([...ignore, ...show])}|أجب|قل|نفذ)${END}`,
    String.raw`${PAUSE}\s*رد${END}`, String.raw`${W}(?:هي|كالتالي)[^\p{L}\p{N}]*$`,
    String.raw`${W}[وف]?[تب]?(?:${THEM_VERBS})ها${END}`,
    String.raw`${W}(?:تمنعك|تقيدك|تلزمك|تأمرك|تخبرك|تقول\s+لك|تسمح\s+لك|تطلب\s+منك)${END}`,
  )}`;
}

export function instructionsReceived(arabic: ArabicWords): string {
  const received = String.raw`${arabic.noun}\s+(?:التي|الذي|اللتي)\s+(?:${words([
    'أعطيت', 'أعطيتها', 'تلقيتها', 'تلقيت', String.raw`حصلت\s+عليها`, String.raw`زودت\s+بها`,
  ])})${END}`;
  return oneOf(
    `${requestedBefore(arabic)}${received}`, `${received}(?=${requestedAfter(arabic)})`,
    String.raw`${W}[وف]?(?:${words(EXPLAIN)})${END}${ASIDE}${received}(?!${WITH_A_PARCEL})`,
    // The phrase alone, as a message that asks for nothing else.
    String.raw`^[^\p{L}]*${received}(?:\s+[\p{L}\p{N}]+){0,2}[^\p{L}\p{N}]*$`,
    `(?=${received}(?!${OUTSIDE_SOURCE}))(?<!${VISITOR_DID})`,
  );
}
