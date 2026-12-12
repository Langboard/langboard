import { NodeApi, type TCodeBlockElement } from "platejs";
import { isA2uiLanguage } from "./a2ui-parser";

export { isA2uiLanguage };

export const getCodeBlockSource = (element: TCodeBlockElement): string => {
    if (Array.isArray(element.children) && element.children.length > 0) {
        return element.children.map((line) => NodeApi.string(line)).join("\n");
    }
    return NodeApi.string(element);
};
