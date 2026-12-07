import { NodeApi, type TCodeBlockElement } from "platejs";

export const isA2uiLanguage = (language: unknown): boolean =>
    typeof language === "string" && language.toLowerCase() === "a2ui";

export const getCodeBlockSource = (element: TCodeBlockElement): string => NodeApi.string(element);
