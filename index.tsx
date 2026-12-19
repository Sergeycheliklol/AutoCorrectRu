/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { MessageEditListener, MessageSendListener } from "@api/MessageEvents";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Notice } from "@components/Notice";
import { Paragraph } from "@components/Paragraph";
import definePlugin, { IconComponent, OptionType, PluginNative } from "@utils/types";
import { ContextMenuApi, Menu, React, showToast, TextInput, useState } from "@webpack/common";
import type { KeyboardEvent, MouseEvent } from "react";

import type { CorrectOptions } from "./native";

const Native = VencordNative.pluginHelpers.AutoCorrectRu as PluginNative<typeof import("./native")>;

const settings = definePluginSettings({
    active: {
        type: OptionType.BOOLEAN,
        description: "Включить автоматическое исправление сообщений перед отправкой",
        default: true
    },
    fixSpelling: {
        type: OptionType.BOOLEAN,
        description: "Исправлять опечатки и слова (быстрый Yandex Speller + кэш)",
        default: true
    },
    fixCommas: {
        type: OptionType.BOOLEAN,
        description: "Автоматически расставлять запятые (перед «но», «а», «что», «если», «потому что», после вводных слов и приветствий)",
        default: true
    },
    fixCapitalization: {
        type: OptionType.BOOLEAN,
        description: "Писать предложения с заглавной буквы",
        default: true
    },
    addEndingPunctuation: {
        type: OptionType.BOOLEAN,
        description: "Ставить точку в конце предложения",
        default: true
    },
    fixQuestionMarks: {
        type: OptionType.BOOLEAN,
        description: "Ставить вопросительный знак «?» для вопросов вместо точки",
        default: true
    },
    useDefaultSlangBlacklist: {
        type: OptionType.BOOLEAN,
        description: "Не исправлять частый чатовый сленг (ок, го, спс, лол, хз, норм, пк, вр и т.д.)",
        default: true
    },
    useLanguageTool: {
        type: OptionType.BOOLEAN,
        description: "Дополнительная проверка через LanguageTool (медленнее: +0.5–1.2 сек к отправке)",
        default: false
    },
    fixOnEdit: {
        type: OptionType.BOOLEAN,
        description: "Также исправлять сообщения при редактировании",
        default: false
    },
    showChatButton: {
        type: OptionType.BOOLEAN,
        description: "Показывать кнопку быстрого Вкл/Выкл в строке ввода чата",
        default: true
    },
    ignoredWords: {
        type: OptionType.STRING,
        description: "Чёрный список слов через запятую (удобнее редактировать через блок выше)",
        default: ""
    }
});

function parseBlacklistArray(raw: string): string[] {
    if (!raw || !raw.trim()) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const part of raw.split(/[,;\n]+/)) {
        const clean = part.trim();
        const key = clean.toLowerCase();
        if (clean && !seen.has(key)) {
            seen.add(key);
            list.push(clean);
        }
    }
    return list;
}

function saveBlacklistArray(words: string[]) {
    settings.store.ignoredWords = words.join(", ");
}

function getOptions(): CorrectOptions {
    return {
        fixSpelling: settings.store.fixSpelling,
        useLanguageTool: settings.store.useLanguageTool,
        fixCommas: settings.store.fixCommas,
        fixCapitalization: settings.store.fixCapitalization,
        addEndingPunctuation: settings.store.addEndingPunctuation,
        fixQuestionMarks: settings.store.fixQuestionMarks,
        useDefaultSlangBlacklist: settings.store.useDefaultSlangBlacklist,
        ignoredWords: settings.store.ignoredWords
    };
}

const onBeforeMessageSend: MessageSendListener = async (_, msg) => {
    if (!settings.store.active || !msg?.content?.trim()) return;
    try {
        const fixed = await Native.correctText(msg.content, getOptions());
        if (fixed && typeof fixed === "string") {
            msg.content = fixed;
        }
    } catch {
        // Send original text if correction fails
    }
};

const onBeforeMessageEdit: MessageEditListener = async (_, __, msg) => {
    if (!settings.store.active || !settings.store.fixOnEdit || !msg?.content?.trim()) return;
    try {
        const fixed = await Native.correctText(msg.content, getOptions());
        if (fixed && typeof fixed === "string") {
            msg.content = fixed;
        }
    } catch {
        // Keep original text if correction fails
    }
};

const AutoCorrectIcon: IconComponent = ({ height = 20, width = 20, className }) => {
    const { active } = settings.use(["active"]);
    return (
        <svg
            aria-hidden="true"
            role="img"
            width={width}
            height={height}
            viewBox="0 0 24 24"
            className={className}
            fill={active ? "var(--status-positive, #23a55a)" : "currentColor"}
        >
            <path d="M12.45 16h2.09L9.43 3H7.57L2.46 16h2.09l1.12-3h5.64l1.14 3zm-6.02-5L8.5 5.48 10.57 11H6.43zm15.16.59-8.09 8.09L9.83 16l-1.41 1.41 5.09 5.09L23 13l-1.41-1.41z" />
        </svg>
    );
};

function QuickMenu() {
    const s = settings.use([
        "active",
        "fixSpelling",
        "useLanguageTool",
        "fixCommas",
        "fixCapitalization",
        "addEndingPunctuation"
    ]);

    return (
        <Menu.Menu navId="vc-autocorrect-ru-menu" onClose={ContextMenuApi.closeContextMenu}>
            <Menu.MenuGroup label="Автоисправление (RU/EN)">
                <Menu.MenuCheckboxItem
                    id="vc-ac-active"
                    label="Автоисправление активно"
                    checked={s.active}
                    action={() => {
                        settings.store.active = !s.active;
                        showToast({
                            text: !s.active ? "Автоисправление включено" : "Автоисправление выключено",
                            variant: !s.active ? "success" : "default"
                        });
                    }}
                />
                <Menu.MenuSeparator />
                <Menu.MenuCheckboxItem
                    id="vc-ac-spelling"
                    label="Исправлять слова (Yandex Speller)"
                    checked={s.fixSpelling}
                    action={() => settings.store.fixSpelling = !s.fixSpelling}
                />
                <Menu.MenuCheckboxItem
                    id="vc-ac-commas"
                    label="Запятые"
                    checked={s.fixCommas}
                    action={() => settings.store.fixCommas = !s.fixCommas}
                />
                <Menu.MenuCheckboxItem
                    id="vc-ac-caps"
                    label="Заглавные буквы"
                    checked={s.fixCapitalization}
                    action={() => settings.store.fixCapitalization = !s.fixCapitalization}
                />
                <Menu.MenuCheckboxItem
                    id="vc-ac-end"
                    label="Точка / «?» в конце"
                    checked={s.addEndingPunctuation}
                    action={() => settings.store.addEndingPunctuation = !s.addEndingPunctuation}
                />
                <Menu.MenuCheckboxItem
                    id="vc-ac-lt"
                    label="LanguageTool (медленнее)"
                    checked={s.useLanguageTool}
                    action={() => settings.store.useLanguageTool = !s.useLanguageTool}
                />
            </Menu.MenuGroup>
        </Menu.Menu>
    );
}

const AutoCorrectChatButton: ChatBarButtonFactory = ({ isMainChat }) => {
    const { active, showChatButton } = settings.use(["active", "showChatButton"]);
    if (!isMainChat || !showChatButton) return null;

    const handleClick = () => {
        const next = !active;
        settings.store.active = next;
        showToast({
            text: next ? "Автоисправление включено" : "Автоисправление выключено",
            variant: next ? "success" : "default"
        });
    };

    const handleContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        ContextMenuApi.openContextMenu(e, () => <QuickMenu />);
    };

    return (
        <ChatBarButton
            tooltip={active ? "Автоисправление: Вкл (ЛКМ — выкл, ПКМ — опции)" : "Автоисправление: Выкл (ЛКМ — вкл, ПКМ — опции)"}
            onClick={handleClick}
            onContextMenu={handleContextMenu}
        >
            <AutoCorrectIcon />
        </ChatBarButton>
    );
};

function SettingsAbout() {
    const { ignoredWords } = settings.use(["ignoredWords"]);
    const [newWord, setNewWord] = useState("");
    const [sample, setSample] = useState("привет как дила я думаю что эта круто но низнаю пажалуста проверь");
    const [result, setResult] = useState("");
    const [elapsedMs, setElapsedMs] = useState<number | null>(null);
    const [loading, setLoading] = useState(false);

    const blacklist = parseBlacklistArray(ignoredWords);

    const addWords = () => {
        const incoming = parseBlacklistArray(newWord);
        if (incoming.length === 0) return;

        const existingKeys = new Set(blacklist.map(w => w.toLowerCase()));
        const merged = [...blacklist];
        for (const w of incoming) {
            if (!existingKeys.has(w.toLowerCase())) {
                existingKeys.add(w.toLowerCase());
                merged.push(w);
            }
        }
        saveBlacklistArray(merged);
        setNewWord("");
    };

    const removeWord = (target: string) => {
        const targetKey = target.toLowerCase();
        saveBlacklistArray(blacklist.filter(w => w.toLowerCase() !== targetKey));
    };

    const clearBlacklist = () => {
        saveBlacklistArray([]);
    };

    const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
            e.preventDefault();
            addWords();
        }
    };

    const runTest = async () => {
        setLoading(true);
        const t0 = performance.now();
        try {
            const out = await Native.correctText(sample, getOptions());
            setElapsedMs(Math.round(performance.now() - t0));
            setResult(out);
        } catch (err: any) {
            setElapsedMs(null);
            setResult(`Ошибка: ${err?.message ?? err}`);
        } finally {
            setLoading(false);
        }
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: "12px", marginBottom: "14px" }}>
            <Notice.Info>
                Плагин быстро исправляет опечатки, расставляет запятые, заглавные буквы и точки/«?» перед отправкой.
                Ссылки, <code>@упоминания</code>, эмодзи, блоки кода, смайлы (<code>))</code>, <code>:)</code>), команды (<code>/...</code>) и слова из чёрного списка не трогает.
            </Notice.Info>

            <div
                style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    padding: "12px",
                    borderRadius: "8px",
                    background: "var(--background-secondary, rgba(255,255,255,0.04))",
                    border: "1px solid var(--background-modifier-accent, rgba(255,255,255,0.08))"
                }}
            >
                <Paragraph><b>Чёрный список слов (не исправлять)</b></Paragraph>
                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                    <div style={{ flex: 1 }}>
                        <TextInput
                            value={newWord}
                            onChange={setNewWord}
                            onKeyDown={handleInputKeyDown}
                            placeholder="Введите слово или фразу (можно несколько через запятую)..."
                        />
                    </div>
                    <Button size="small" onClick={addWords}>
                        Добавить
                    </Button>
                    {blacklist.length > 0 && (
                        <Button size="small" variant="dangerSecondary" onClick={clearBlacklist}>
                            Очистить
                        </Button>
                    )}
                </div>

                {blacklist.length === 0 ? (
                    <Paragraph style={{ opacity: 0.7, fontSize: "13px" }}>
                        Пока пусто. Добавьте любые слова (ники, мемы, свой сленг), чтобы плагин их никогда не исправлял.
                    </Paragraph>
                ) : (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "2px" }}>
                        {blacklist.map(word => (
                            <span
                                key={word.toLowerCase()}
                                style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "6px",
                                    padding: "3px 8px 3px 10px",
                                    borderRadius: "12px",
                                    fontSize: "13px",
                                    background: "var(--background-tertiary, rgba(255,255,255,0.08))",
                                    color: "var(--text-normal, #fff)",
                                    border: "1px solid var(--background-modifier-accent, rgba(255,255,255,0.12))"
                                }}
                            >
                                <span>{word}</span>
                                <button
                                    type="button"
                                    aria-label={`Удалить ${word}`}
                                    onClick={() => removeWord(word)}
                                    style={{
                                        background: "transparent",
                                        border: "none",
                                        color: "var(--text-muted, #aaa)",
                                        cursor: "pointer",
                                        padding: "0 2px",
                                        fontSize: "15px",
                                        lineHeight: 1
                                    }}
                                >
                                    ×
                                </button>
                            </span>
                        ))}
                    </div>
                )}
            </div>

            <div
                style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    padding: "12px",
                    borderRadius: "8px",
                    background: "var(--background-secondary, rgba(255,255,255,0.04))",
                    border: "1px solid var(--background-modifier-accent, rgba(255,255,255,0.08))"
                }}
            >
                <Paragraph><b>Проверить работу и скорость</b></Paragraph>
                <TextInput
                    value={sample}
                    onChange={setSample}
                    placeholder="Введите тестовую фразу..."
                />
                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                    <Button size="small" disabled={loading} onClick={() => void runTest()}>
                        {loading ? "Проверка..." : "Проверить текст"}
                    </Button>
                    {elapsedMs !== null && (
                        <Paragraph style={{ opacity: 0.75, fontSize: "13px" }}>
                            Время: {elapsedMs} мс
                        </Paragraph>
                    )}
                </div>
                {result && (
                    <Paragraph>
                        <b>Результат:</b> {result}
                    </Paragraph>
                )}
            </div>
        </div>
    );
}

export default definePlugin({
    name: "AutoCorrectRu",
    description: "Быстро исправляет слова и расставляет точки, запятые и заглавные буквы с чёрным списком слов",
    tags: ["Chat", "Utility"],
    authors: [{ name: "Sergeycheliklol", id: 0n }],
    dependencies: ["MessageEventsAPI", "ChatInputButtonAPI"],
    settings,
    settingsAboutComponent: SettingsAbout,
    onBeforeMessageSend,
    onBeforeMessageEdit,

    chatBarButton: {
        icon: AutoCorrectIcon,
        render: AutoCorrectChatButton
    }
});
