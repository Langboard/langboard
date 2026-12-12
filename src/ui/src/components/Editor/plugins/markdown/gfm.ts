import remarkGfm from "remark-gfm";
import type { Plugin } from "unified";

export const remarkGfmWithDoubleTilde: Plugin = function () {
    return remarkGfm.call(this, { singleTilde: false });
};
