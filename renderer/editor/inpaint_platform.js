// Platform input rules shared by the desktop and browser-hosted editor.
export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "");
export function primaryModifier(event) { return !!(event && (isMac ? event.metaKey : event.ctrlKey)); }
export function secondaryClick(event) { return event.button === 2 || (isMac && event.button === 0 && event.ctrlKey); }

export function shortcutLabel(text) {
    if (!isMac) return text;
    return String(text).replace(/Ctrl\+((?:Shift\+)?Tab)/g, "Control+$1")
        .replace(/\bCtrl\b/g, "Cmd").replace(/\bAlt\b/g, "Option");
}

// Only generated tooltip attributes are translated; document text and user input are untouched.
export function installShortcutTitles(root) {
    if (!isMac) return null;
    const update = (element) => {
        if (element.nodeType !== 1) return;
        if (element.hasAttribute("title")) {
            const before = element.getAttribute("title"), after = shortcutLabel(before);
            if (before !== after) element.setAttribute("title", after);
        }
        for (const child of element.querySelectorAll("[title]")) {
            const before = child.getAttribute("title"), after = shortcutLabel(before);
            if (before !== after) child.setAttribute("title", after);
        }
    };
    update(root);
    const observer = new MutationObserver((records) => {
        for (const record of records) {
            if (record.type === "attributes") update(record.target);
            else for (const node of record.addedNodes) update(node);
        }
    });
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });
    return observer;
}
