/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { IpcMainInvokeEvent } from "electron";

const YANDEX_SPELLER_URL = "https://speller.yandex.net/services/spellservice.json/checkText";
const LANGUAGETOOL_URL = "https://api.languagetool.org/v2/check";

const YANDEX_TIMEOUT_MS = 600;
const LANGUAGETOOL_TIMEOUT_MS = 1200;

// IGNORE_UPPERCASE (1) | IGNORE_DIGITS (2) | IGNORE_URLS (4) | IGNORE_CAPITALIZATION (512)
const YANDEX_OPTIONS = 519;

// In-memory caches to avoid redundant API round-trips
const MAX_WORD_CACHE = 4000;
const MAX_RESULT_CACHE = 150;
const knownValidWords = new Set<string>();
const resultCache = new Map<string, string>();

// Short / context-dependent words that should still be checked by Speller rather than cached blindly
const CONTEXT_SENSITIVE_WORDS = new Set([
    "эта", "это", "этот", "эти", "эту", "том", "того", "тут", "там",
    "не", "ни", "он", "она", "оно", "они", "мы", "вы", "ты", "я",
    "то", "те", "та", "ту", "чем", "тем", "все", "всё", "ещё", "еще",
    "дел", "дела", "дело", "нет", "да", "ну", "же", "ли", "бы"
]);

const DEFAULT_IGNORED_WORDS = new Set([
    "ок", "окей", "лол", "кек", "го", "хз", "пон", "спс", "пж", "пжлст",
    "ага", "угу", "ахах", "ахаха", "ахахах", "хах", "хаха", "хахах", "хахаха",
    "мб", "др", "пк", "вр", "лс", "вк", "тг", "дс", "чзх", "имба", "кринж",
    "норм", "чел", "бро", "кста", "лан", "ладн", "ща", "щас", "типа", "вайб",
    "дискорд", "эквикорд", "венкорд", "стим", "роблокс", "майн", "майнкрафт",
    "ps5", "xbox", "vr", "pc", "discord", "equicord", "vencord"
]);

const MERGED_TYPO_MAP: Record<string, string> = {
    "низнаю": "не знаю",
    "незнаю": "не знаю",
    "нимогу": "не могу",
    "немогу": "не могу",
    "нибуду": "не буду",
    "небуду": "не буду",
    "нихочу": "не хочу",
    "нехочу": "не хочу",
    "нинадо": "не надо",
    "ненадо": "не надо",
    "нипонял": "не понял",
    "непонял": "не понял",
    "нипонимаю": "не понимаю",
    "непонимаю": "не понимаю",
    "нивижу": "не вижу",
    "невижу": "не вижу",
    "нипомню": "не помню",
    "непомню": "не помню",
    "потомучто": "потому что",
    "таккак": "так как",
    "тоесть": "то есть",
    "вобщем": "в общем",
    "вообщем": "в общем",
    "впринципе": "в принципе",
    "изза": "из-за",
    "иза": "из-за",
    "помоему": "по-моему",
    "потвоему": "по-твоему",
    "какнибудь": "как-нибудь",
    "чтонибудь": "что-нибудь",
    "ктонибудь": "кто-нибудь",
    "гденибудь": "где-нибудь",
    "когданибудь": "когда-нибудь",
    "както": "как-то",
    "чтото": "что-то",
    "ктото": "кто-то",
    "гдето": "где-то",
    "когдато": "когда-то",
    "почемуто": "почему-то",
    "зачемто": "зачем-то",
    "кудато": "куда-то",
    "откудато": "откуда-то",
    "всетаки": "всё-таки",
    "всётаки": "всё-таки",
    "вопервых": "во-первых",
    "вовторых": "во-вторых",
    "втретьих": "в-третьих",
    "какбудто": "как будто",
    "типо": "типа"
};

export interface CorrectOptions {
    fixSpelling: boolean;
    useLanguageTool: boolean;
    fixCommas: boolean;
    fixCapitalization: boolean;
    addEndingPunctuation: boolean;
    fixQuestionMarks: boolean;
    useDefaultSlangBlacklist: boolean;
    ignoredWords: string;
}

interface YandexMatch {
    code: number;
    pos: number;
    len: number;
    word: string;
    s: string[];
}

interface LanguageToolMatch {
    offset: number;
    length: number;
    replacements: Array<{ value: string; }>;
    rule?: {
        id?: string;
        category?: { id?: string; };
    };
}

const WORD_CHAR = "[а-яёА-ЯЁa-zA-Z0-9_-]";
const BOUND_L = `(?<!${WORD_CHAR})`;
const BOUND_R = `(?!${WORD_CHAR})`;

function preserveCase(original: string, replacement: string): string {
    if (!original || !replacement) return replacement;
    const letters = original.replace(/[^а-яёА-ЯЁa-zA-Z]/g, "");
    if (letters.length > 1 && letters === letters.toUpperCase()) {
        return replacement.toUpperCase();
    }
    const first = original[0];
    if (first === first.toUpperCase() && first !== first.toLowerCase()) {
        return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
}

function parseCustomBlacklist(csv: string): Set<string> {
    const set = new Set<string>();
    if (typeof csv === "string" && csv.trim()) {
        for (const item of csv.split(/[,;\n]+/)) {
            const clean = item.trim().toLowerCase();
            if (clean) set.add(clean);
        }
    }
    return set;
}

function buildIgnoreSet(customBlacklist: Set<string>, includeDefaults: boolean): Set<string> {
    const set = new Set<string>(customBlacklist);
    if (includeDefaults) {
        for (const w of DEFAULT_IGNORED_WORDS) set.add(w);
    }
    return set;
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function protectTokens(input: string, customBlacklist: Set<string>): { text: string; tokens: string[]; words: string[]; } {
    const tokens: string[] = [];
    const words: string[] = [];
    const stashToken = (match: string) => {
        const idx = tokens.length;
        tokens.push(match);
        return `ZZTOKEN${idx}ZZ`;
    };
    const stashWord = (match: string) => {
        const idx = words.length;
        words.push(match);
        return `ZZWORD${idx}ZZ`;
    };

    let text = input;
    // 1. Fenced code blocks
    text = text.replace(/```[\s\S]*?```/g, stashToken);
    // 2. Inline code
    text = text.replace(/`[^`\n]+`/g, stashToken);
    // 3. URLs
    text = text.replace(/https?:\/\/[^\s<>]+|www\.[^\s<>]+/gi, stashToken);
    // 4. Discord mentions, channels, roles, custom emojis, timestamps, slash commands
    text = text.replace(/<(?:@!?|@&|#|a?:\w+:|t:|\/[^:>]+:)\d+(?::[tTdDfFR])?>/g, stashToken);
    // 5. Classic text emoticons
    text = text.replace(/(?:^|(?<=\s))(?:[:;=8][-o*']?[\)\]\(\[dDpP\/:\\}{@\|]|<3|\^_\^|[xXхХ][dDдД])(?=\s|$)/g, stashToken);
    // 6. Russian parenthesis smiles like )) or (((
    text = text.replace(/(?<=\S)[)(]{2,}(?=\s|$)|(?<=\s)[)(]+(?=\s|$)/g, stashToken);

    // 7. User's explicit blacklist words/phrases (protected from word changes, still allows normal sentence punctuation)
    if (customBlacklist.size > 0) {
        const sorted = Array.from(customBlacklist).sort((a, b) => b.length - a.length);
        const pattern = sorted.map(escapeRegExp).join("|");
        const blacklistRe = new RegExp(`${BOUND_L}(?:${pattern})${BOUND_R}`, "gi");
        text = text.replace(blacklistRe, stashWord);
    }

    return { text, tokens, words };
}

function restoreTokens(text: string, tokens: string[], words: string[]): string {
    let out = text.replace(/ZZWORD(\d+)ZZ/g, (full, idxStr) => {
        const idx = Number(idxStr);
        return Number.isInteger(idx) && idx >= 0 && idx < words.length ? words[idx] : full;
    });
    out = out.replace(/ZZTOKEN(\d+)ZZ/g, (full, idxStr) => {
        const idx = Number(idxStr);
        return Number.isInteger(idx) && idx >= 0 && idx < tokens.length ? tokens[idx] : full;
    });
    return out;
}

function fixMergedTypos(text: string, ignored: Set<string>): string {
    const keys = Object.keys(MERGED_TYPO_MAP).join("|");
    const regex = new RegExp(`${BOUND_L}(${keys})${BOUND_R}`, "gi");
    return text.replace(regex, match => {
        const lower = match.toLowerCase();
        if (ignored.has(lower)) return match;
        const replacement = MERGED_TYPO_MAP[lower];
        return replacement ? preserveCase(match, replacement) : match;
    });
}

function extractCheckableWords(text: string): string[] {
    const cleaned = text.replace(/ZZ(?:TOKEN|WORD)\d+ZZ/g, " ");
    return cleaned.match(/[а-яёА-ЯЁa-zA-Z]{2,}/g) ?? [];
}

function needsYandexSpeller(text: string, ignored: Set<string>): boolean {
    const words = extractCheckableWords(text);
    if (words.length === 0) return false;

    for (const w of words) {
        const lower = w.toLowerCase();
        if (ignored.has(lower)) continue;
        // Always check context-sensitive words or words not yet confirmed valid
        if (CONTEXT_SENSITIVE_WORDS.has(lower) || !knownValidWords.has(lower)) {
            return true;
        }
    }
    return false;
}

function rememberValidWords(text: string, erroredWords: Set<string>, ignored: Set<string>) {
    const words = extractCheckableWords(text);
    for (const w of words) {
        const lower = w.toLowerCase();
        if (lower.length < 4) continue;
        if (ignored.has(lower) || CONTEXT_SENSITIVE_WORDS.has(lower) || erroredWords.has(lower)) continue;
        if (knownValidWords.size >= MAX_WORD_CACHE) {
            knownValidWords.clear();
        }
        knownValidWords.add(lower);
    }
}

async function applyYandexSpeller(text: string, ignored: Set<string>): Promise<string> {
    if (!needsYandexSpeller(text, ignored)) return text;

    try {
        const body = new URLSearchParams({
            text,
            lang: "ru,en",
            options: String(YANDEX_OPTIONS)
        });

        const res = await fetch(YANDEX_SPELLER_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
            signal: AbortSignal.timeout(YANDEX_TIMEOUT_MS)
        });

        if (!res.ok) return text;

        const matches = await res.json() as YandexMatch[];
        if (!Array.isArray(matches)) return text;

        const erroredWords = new Set<string>();
        for (const m of matches) {
            if (m?.word) erroredWords.add(m.word.toLowerCase());
        }
        rememberValidWords(text, erroredWords, ignored);

        if (matches.length === 0) return text;

        // Apply from right to left so offsets stay valid
        const sorted = [...matches].sort((a, b) => b.pos - a.pos);
        let result = text;

        for (const m of sorted) {
            if (!m || typeof m.pos !== "number" || typeof m.len !== "number" || !Array.isArray(m.s) || m.s.length === 0) {
                continue;
            }
            const original = result.slice(m.pos, m.pos + m.len);
            if (!original || /ZZ(?:TOKEN|WORD)\d+ZZ/i.test(original)) continue;
            if (ignored.has(original.toLowerCase())) continue;

            const suggestion = m.s[0];
            if (!suggestion || suggestion.toLowerCase() === original.toLowerCase()) continue;

            const replacement = preserveCase(original, suggestion);
            result = result.slice(0, m.pos) + replacement + result.slice(m.pos + m.len);
        }

        return result;
    } catch {
        return text;
    }
}

async function applyLanguageTool(text: string, ignored: Set<string>): Promise<string> {
    const wordCount = (text.replace(/ZZTOKEN\d+ZZ/g, "").match(/[а-яёА-ЯЁa-zA-Z]+/g) ?? []).length;
    if (wordCount < 2) return text;

    const hasCyrillic = /[а-яёА-ЯЁ]/.test(text);
    const language = hasCyrillic ? "ru-RU" : "en-US";

    try {
        const body = new URLSearchParams({
            text,
            language,
            disabledCategories: "TYPOS,CASING",
            disabledRules: "MORFOLOGIK_RULE_RU_RU,MORFOLOGIK_RULE_EN_US,UPPERCASE_SENTENCE_START,WHITESPACE_RULE,PUNCTUATION_PARAGRAPH_END"
        });

        const res = await fetch(LANGUAGETOOL_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: body.toString(),
            signal: AbortSignal.timeout(LANGUAGETOOL_TIMEOUT_MS)
        });

        if (!res.ok) return text;

        const data = await res.json() as { matches?: LanguageToolMatch[]; };
        const matches = data.matches;
        if (!Array.isArray(matches) || matches.length === 0) return text;

        const sorted = [...matches].sort((a, b) => b.offset - a.offset);
        let result = text;
        let lastStart = Infinity;

        for (const m of sorted) {
            if (!m || typeof m.offset !== "number" || typeof m.length !== "number") continue;
            if (!Array.isArray(m.replacements) || m.replacements.length === 0) continue;
            if (m.offset + m.length > lastStart) continue;

            const ruleId = m.rule?.id ?? "";
            if (ruleId.includes("MORFOLOGIK") || ruleId.includes("HUNSPELL") || ruleId.includes("SPELLER")) continue;

            const original = result.slice(m.offset, m.offset + m.length);
            if (!original || /ZZ(?:TOKEN|WORD)\d+ZZ/i.test(original)) continue;
            if (ignored.has(original.trim().toLowerCase())) continue;

            const replacement = m.replacements[0]?.value;
            if (!replacement || replacement === original) continue;

            result = result.slice(0, m.offset) + replacement + result.slice(m.offset + m.length);
            lastStart = m.offset;
        }

        return result;
    } catch {
        return text;
    }
}

function cleanSpacing(line: string): string {
    let s = line.replace(/[ \t]{2,}/g, " ");
    s = s.replace(/[ \t]+([,.!?:;])/g, "$1");
    s = s.replace(/([,;:])([а-яёА-ЯЁa-zA-Z])/g, "$1 $2");
    s = s.replace(/([.!?])([а-яёА-ЯЁa-zA-Z])/g, "$1 $2");
    return s;
}

const CLAUSE_VERBS_BEFORE_CHTO = new Set([
    "думаю", "думал", "думала", "думают", "думаешь", "думаем",
    "знаю", "знал", "знала", "знают", "знаешь", "знаем",
    "вижу", "видел", "видела", "видят", "видишь", "видно",
    "понял", "поняла", "поняли", "понимаю", "понимаешь", "понятно",
    "сказал", "сказала", "сказали", "говорю", "говорил", "говорила", "говорят",
    "считаю", "считал", "считает", "считают", "кажется", "казалось",
    "уверен", "уверена", "уверены", "надеюсь", "надеялся",
    "помню", "помнил", "забыл", "забыла", "забыли",
    "слышал", "слышала", "написал", "написала", "написали",
    "проверь", "проверьте", "сделай", "сделайте", "покажи", "покажите", "расскажи",
    "оказалось", "выяснилось", "получается", "выходит", "значит",
    "жаль", "рад", "рада", "хорошо", "плохо", "круто", "классно",
    "ясно", "главное", "странно", "интересно", "важно", "прикольно", "нормально"
]);

const SKIP_BEFORE_CHTO = new Set([
    "потому", "так", "того", "всё", "все", "ничего", "во", "на", "за",
    "про", "при", "пока", "только", "разве", "чуть", "ли", "если", "ну", "а",
    "и", "да", "вот", "ты", "вы", "он", "она", "они", "мы", "это", "тут", "там",
    "кто", "или", "не", "ни", "от", "до", "из", "чем", "вроде", "мол"
]);

const SKIP_BEFORE_A = new Set([
    "и", "но", "да", "или", "ни", "ну", "ой", "эх", "ай", "а", "не"
]);

const SKIP_BEFORE_WH = new Set([
    "и", "а", "но", "или", "ну", "да", "то", "вот", "там", "тут", "здесь",
    "всегда", "никогда", "тогда", "теперь", "сейчас", "ты", "вы", "он", "она", "мы", "они"
]);

function applyRussianCommasToSegment(segment: string): string {
    let s = segment;

    // 1. Greetings at start of sentence followed by continuation
    s = s.replace(
        new RegExp(`^(\\s*(?:(?:привет|приветик|здравствуй|здравствуйте|здорово|здарова|хай)(?:\\s+(?:всем|тебе|вам))?|доброе утро|добрый день|добрый вечер))(\\s+)(?!(?:от|из|народу)${BOUND_R})([а-яёА-ЯЁa-zA-Z])`, "i"),
        "$1,$2$3"
    );

    // 2. Sentence-start introductory words/phrases followed by another word
    const startIntro = [
        "кстати", "короче", "вообще-то", "наверное", "наверно", "конечно",
        "пожалуй", "возможно", "видимо", "по-моему", "по-твоему",
        "к сожалению", "к счастью", "например", "допустим", "предположим",
        "во-первых", "во-вторых", "в-третьих", "в общем", "в целом", "в принципе",
        "итак", "следовательно", "пожалуйста", "извини", "извините",
        "прости", "простите", "слушай", "слушайте", "хорошо", "ладно"
    ].join("|");
    s = s.replace(
        new RegExp(`^(\\s*(?:${startIntro}))(\\s+)([а-яёА-ЯЁa-zA-Z])`, "i"),
        "$1,$2$3"
    );

    // 3. Compound conjunctions (comma BEFORE the whole compound)
    const compounds = [
        "потому что", "так как", "так что", "для того чтобы", "из-за того что",
        "несмотря на то что", "вместо того чтобы", "как будто", "то есть",
        "а именно", "а также", "а то", "да и", "или же", "даже если"
    ].join("|");
    s = s.replace(
        new RegExp(`([а-яёА-ЯЁa-zA-Z0-9]{2,})(\\s+)(${compounds})${BOUND_R}`, "gi"),
        "$1,$2$3"
    );

    // 4. Single strong conjunctions & relative pronouns
    const strongConj = [
        "но", "однако", "зато", "причём", "причем", "поэтому", "ведь",
        "словно", "будто", "хотя", "чтобы", "чтоб",
        "который", "которая", "которое", "которые", "которого", "которой",
        "которому", "которую", "которым", "которых", "которыми", "котором"
    ].join("|");
    s = s.replace(
        new RegExp(`([а-яёА-ЯЁa-zA-Z0-9]{2,})(\\s+)(${strongConj})${BOUND_R}`, "gi"),
        (full, prev: string, sp: string, conj: string, offset: number) => {
            const prevLower = prev.toLowerCase();
            if (conj.toLowerCase() === "будто" && prevLower === "как") return full;
            if ((conj.toLowerCase() === "чтобы" || conj.toLowerCase() === "чтоб") && (prevLower === "того" || prevLower === "то")) return full;
            if (prevLower === "и" || prevLower === "а" || prevLower === "но") return full;
            const before = s.slice(0, offset);
            if (/,\s*$/.test(before)) return full;
            return `${prev},${sp}${conj}`;
        }
    );

    // 5. Conjunction "если"
    s = s.replace(
        new RegExp(`([а-яёА-ЯЁa-zA-Z0-9]{2,})(\\s+)(если)${BOUND_R}`, "gi"),
        (full, prev: string, sp: string, conj: string) => {
            const p = prev.toLowerCase();
            if (p === "даже" || p === "как" || p === "но" || p === "или" || p === "ну") return full;
            return `${prev},${sp}${conj}`;
        }
    );

    // 6. Conjunction "а"
    s = s.replace(
        new RegExp(`([а-яёА-ЯЁa-zA-Z0-9]{2,})(\\s+)(а)(\\s+[а-яёА-ЯЁa-zA-Z])`, "gi"),
        (full, prev: string, sp: string, conj: string, after: string) => {
            if (SKIP_BEFORE_A.has(prev.toLowerCase())) return full;
            return `${prev},${sp}${conj}${after}`;
        }
    );

    // 7. Subordinating "что"
    s = s.replace(
        new RegExp(`([а-яёА-ЯЁa-zA-Z0-9]+)(\\s+)(что)${BOUND_R}`, "gi"),
        (full, prev: string, sp: string, conj: string, offset: number) => {
            const prevLower = prev.toLowerCase();
            if (SKIP_BEFORE_CHTO.has(prevLower)) return full;

            const prefix = s.slice(0, offset + prev.length);
            const wordsBefore = (prefix.match(/[а-яёА-ЯЁa-zA-Z]+/g) ?? []).length;

            if (/(?:^|\s)не\s+(?:за|то)$/i.test(prefix)) return full;

            if (prevLower === "то" || CLAUSE_VERBS_BEFORE_CHTO.has(prevLower) || (wordsBefore >= 2 && prev.length >= 3)) {
                return `${prev},${sp}${conj}`;
            }
            return full;
        }
    );

    // 8. Mid-sentence "когда / где / куда / откуда / почему / зачем"
    s = s.replace(
        new RegExp(`([а-яёА-ЯЁa-zA-Z0-9]{3,})(\\s+)(когда|где|куда|откуда|почему|зачем)${BOUND_R}`, "gi"),
        (full, prev: string, sp: string, wh: string, offset: number) => {
            if (SKIP_BEFORE_WH.has(prev.toLowerCase())) return full;
            const prefix = s.slice(0, offset + prev.length);
            const wordsBefore = (prefix.match(/[а-яёА-ЯЁa-zA-Z]+/g) ?? []).length;
            if (wordsBefore < 2) return full;
            return `${prev},${sp}${wh}`;
        }
    );

    // 9. Mid/end-of-sentence unambiguous introductory words
    const midIntro = [
        "пожалуйста", "кстати", "наверное", "наверно", "по-моему", "по-твоему",
        "к сожалению", "к счастью", "например", "во-первых", "во-вторых",
        "в-третьих", "в общем", "в принципе", "пожалуй", "допустим"
    ].join("|");
    s = s.replace(
        new RegExp(`([а-яёА-ЯЁa-zA-Z0-9]{2,})(\\s+)(${midIntro})${BOUND_R}`, "gi"),
        "$1,$2$3"
    );
    s = s.replace(
        new RegExp(`${BOUND_L}(${midIntro})(\\s+)([а-яёА-ЯЁa-zA-Z])`, "gi"),
        "$1,$2$3"
    );

    // 10. Clean duplicate commas/spaces
    s = s.replace(/,\s*,+/g, ",");
    s = s.replace(/([.!?…:;—-])\s*,/g, "$1");

    return s;
}

function isRussianQuestion(sentence: string): boolean {
    const clean = sentence.replace(/ZZTOKEN\d+ZZ/g, "").trim();
    if (!clean) return false;

    const lower = clean.toLowerCase();
    const END = "(?![а-яёa-z0-9_-])";
    const stripped = lower.replace(
        new RegExp(`^(?:(?:(?:привет|приветик|здравствуй|здравствуйте|здорово|здарова|хай)(?:\\s+(?:всем|тебе|вам))?|слушай|слушайте|кстати|извини|извините|прости|простите|пожалуйста|ну|а|и|но|ээ|хм|блин)${END}\\s*,?\\s*)+`, "i"),
        ""
    ).trim();

    if (/^(?:я\s+(?:не\s+)?(?:знаю|думаю|понял|понимаю|уверен|надеюсь|хочу|считаю)|не\s+знаю|скажи|проверь|посмотри|подскажи|расскажи|как\s+(?:будто|раз|только|же|правило|минимум|максимум)|что\s+ж)/i.test(stripped)) {
        return false;
    }

    if (
        new RegExp(`^(?:кто|где|куда|откуда|когда|почему|зачем|сколько|чей|чья|чьё|чье|чьи|какой|какая|какое|какие|каким|каких|какую)${END}`, "i").test(stripped)
        || /^как\s+(?:дела|ты|вы|оно|тебе|вам|это|так|можно|сделать|там|тут|попасть|найти|включить|выключить|убрать|исправить|настроить|поставить|запустить|работает|долго|часто|скоро)/i.test(stripped)
        || new RegExp(`^что\\s+(?:делаешь|делаете|это|там|тут|случилось|произошло|нового|такое|сказал|думаешь|хочешь|будем|делать|нужно|надо|дальше|значит|если|за${END}|с${END})`, "i").test(stripped)
        || new RegExp(`^(?:можно|можешь|можете|сможешь|сможете|будешь|будете|хочешь|хотите|пойдёшь|пойдешь|придёшь|придешь|знаешь|знаете|помнишь|помните|видел|видела|видели|слышал|слышали|получилось|получится|работает|есть\\s+ли|правда\\s+ли|нормально\\s+ли|нормально\\s+то,?\\s+что)${END}`, "i").test(stripped)
        || new RegExp(`^(?:а\\s+(?:ты|вы|как|что|где|когда|почему|зачем|можно|если|нормально|есть|будешь|хочешь))${END}`, "i").test(stripped)
    ) {
        return true;
    }

    if (/(?:^|\s)(?:что\s+ли|или\s+нет|или\s+как|не\s+так\s+ли|а\s+ты|а\s+вы)$/i.test(stripped)) {
        return true;
    }

    if (/\sли(?:\s|$)/i.test(stripped) && !/^(?:я\s+|мы\s+|он\s+|она\s+|они\s+|не\s+|проверь|скажи)/i.test(stripped)) {
        return true;
    }

    return false;
}

function capitalizeText(text: string): string {
    let s = text.replace(/^(\s*(?:>\s*)?[*_~|]*)([а-яёa-z])/, (_, prefix: string, ch: string) => prefix + ch.toUpperCase());
    s = s.replace(/([.!?…])(\s+[*_~|]*)([а-яёa-z])/g, (_, punct: string, sp: string, ch: string) => punct + sp + ch.toUpperCase());
    return s;
}

function addEndingPunctuationToLine(line: string, fixQuestionMarks: boolean): string {
    const trimmed = line.trimEnd();
    if (!trimmed) return line;

    if (/ZZTOKEN\d+ZZ[*_~|]*$/.test(trimmed)) return line;
    if (/[.!?…:;—\-)\]}"'»]$/.test(trimmed)) return line;

    const cleanTail = trimmed.replace(/[*_~|]+$/, "");
    if (!/[а-яёА-ЯЁa-zA-Z0-9]$/.test(cleanTail)) return line;

    const parts = cleanTail.split(/[.!?…]+/);
    const lastSentence = parts[parts.length - 1] ?? cleanTail;
    const mark = fixQuestionMarks && isRussianQuestion(lastSentence) ? "?" : ".";

    return trimmed + mark;
}

function processLineLocal(line: string, opts: CorrectOptions): string {
    if (!line.trim()) return line;

    let s = cleanSpacing(line);

    if (opts.fixCommas) {
        const parts = s.split(/([.!?…]+\s+)/);
        for (let i = 0; i < parts.length; i += 2) {
            if (parts[i]) {
                parts[i] = applyRussianCommasToSegment(parts[i]);
            }
        }
        s = parts.join("");
        s = cleanSpacing(s);
    }

    if (opts.fixCapitalization) {
        s = capitalizeText(s);
    }

    if (opts.addEndingPunctuation) {
        s = addEndingPunctuationToLine(s, opts.fixQuestionMarks);
    }

    return s;
}

async function correctTextInternal(input: string, opts: CorrectOptions): Promise<string> {
    if (!input || !input.trim()) return input;

    const trimmed = input.trim();
    if (/^[/!.$?]/.test(trimmed)) return input;

    const cacheKey = `${JSON.stringify(opts)}::${input}`;
    const cached = resultCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const customBlacklist = parseCustomBlacklist(opts.ignoredWords);
    const ignored = buildIgnoreSet(customBlacklist, opts.useDefaultSlangBlacklist !== false);

    const { text: protectedText, tokens, words } = protectTokens(input, customBlacklist);

    const remainingWords = protectedText.replace(/ZZ(?:TOKEN|WORD)\d+ZZ/g, "").trim();
    if (!/[а-яёА-ЯЁa-zA-Z]/.test(remainingWords)) {
        return input;
    }

    let working = protectedText;

    if (opts.fixSpelling) {
        working = fixMergedTypos(working, ignored);
        working = await applyYandexSpeller(working, ignored);
        working = fixMergedTypos(working, ignored);
    }

    if (opts.useLanguageTool) {
        working = await applyLanguageTool(working, ignored);
    }

    const lines = working.split("\n");
    const processedLines = lines.map(line => processLineLocal(line, opts));
    working = processedLines.join("\n");

    const finalText = restoreTokens(working, tokens, words);

    if (resultCache.size >= MAX_RESULT_CACHE) {
        resultCache.clear();
    }
    resultCache.set(cacheKey, finalText);

    return finalText;
}

export async function correctText(_: IpcMainInvokeEvent, input: string, opts: CorrectOptions): Promise<string> {
    try {
        return await correctTextInternal(input, opts);
    } catch {
        return input;
    }
}
