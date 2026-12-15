// How text is cut and fenced for what the model reads and the user is shown: one wording of each, for every lead module.

export const clip = (value: string, size: number): string => value.length > size ? value.slice(0, size) + '…' : value;
/** An outside tool's text inside its <外部工具资料> block: it cannot close the block nor start a section of the prompt (`## 用户刚对你说`…). */
export const fenced = (value: string): string => value.replace(/<\/?\s*外部工具资料/g, '‹外部工具资料').replace(/^([ \t]*)#/gm, '$1＃');
/** The same for what a conversation said, inside `<对话内容>`: it stays in a kept conversation for good, so it must not read as anything else. */
export const quoted = (value: string): string => value.replace(/<\/?\s*对话内容/g, '‹对话内容').replace(/^([ \t]*)#/gm, '$1＃');
export const tail = (value: string, size: number): string => value.length > size ? '…' + value.slice(-size) : value;
/** A line without markdown links, bold or code, on one line. */
export const plain = (value: string): string => value.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();

