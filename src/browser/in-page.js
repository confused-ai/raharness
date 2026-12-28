/** Runs before any script of a page: nobody is there to answer a question. */
function prepare() {
  const asked = [];
  Object.defineProperty(globalThis, "__harness", {
    value: { asked, numbers: new WeakMap(), elements: new Map() },
  });
  globalThis.alert = (text) => void asked.push(`It said: ${text}`);
  globalThis.confirm = (text) => {
    asked.push(`It asked "${text}", and the answer was no.`);
    return false;
  };
  globalThis.prompt = (text) => {
    asked.push(`It asked "${text}", and got no answer.`);
    return null;
  };
  globalThis.print = () => undefined;
  // There is only one tab, so everything opens in it.
  globalThis.open = (url) => {
    if (url) location.assign(url);
    return null;
  };
  const stayHere = (event) => {
    for (const element of event.composedPath())
      if (element.target && element.setAttribute)
        element.setAttribute("target", "_self");
  };
  addEventListener("click", stayHere, true);
  addEventListener("submit", stayHere, true);
  addEventListener(
    "beforeunload",
    (event) => event.stopImmediatePropagation(),
    true,
  );
}

/** Answers one request of the harness. */
function inPage(ask) {
  const MAX_CHARS = 400_000;
  const MAX_OPTIONS = 30;
  const CONTROL =
    "a[href], button, input, textarea, select, summary, [onclick], [contenteditable=''], [contenteditable='true'], [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='switch'], [role='tab'], [role='option'], [role='menuitem'], [role='combobox'], [role='textbox']";
  const HEADING = "h1, h2, h3, h4, h5, h6";
  const ITEM =
    "tr, li, article, [role='row'], [role='listitem'], [role='article']";
  /** How far up to look for what an element belongs to. */
  const MAX_LEVELS = 6;
  /** Smaller frames only count visitors. */
  const MIN_FRAME_PIXELS = 10;
  const MAX_FRAME_URL_CHARS = 200;
  const TYPED = ["textarea", "select"];
  const NOT_TYPED = [
    "button",
    "submit",
    "reset",
    "checkbox",
    "radio",
    "file",
    "image",
    "range",
    "color",
  ];
  const state = globalThis.__harness;
  const short = (text, max = 120) => {
    const line = String(text ?? "")
      // The signs of an icon font mean nothing as text.
      .replace(/[\s\p{Co}]+/gu, " ")
      .trim();
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
  };
  const tagOf = (element) => element.localName;
  const isShown = (element) =>
    element.checkVisibility?.({ visibilityProperty: true }) ?? true;
  /** The page in a frame, unless it is of another site. */
  const pageIn = (element) =>
    (tagOf(element) === "iframe" && element.contentDocument) || undefined;
  /** This page and those in its frames. */
  const allPages = (page = document) => [
    page,
    ...[...page.querySelectorAll("iframe")]
      .map(pageIn)
      .filter(Boolean)
      .flatMap((inner) => allPages(inner)),
  ];

  function kindOf(element) {
    const role = element.getAttribute("role");
    if (role) return role;
    const tag = tagOf(element);
    if (tag === "a") return "link";
    if (tag === "select") return "choice";
    if (tag === "input") {
      if (["submit", "button", "reset", "image"].includes(element.type))
        return "button";
      if (["checkbox", "radio"].includes(element.type)) return element.type;
      return element.type === "text" ? "field" : `${element.type} field`;
    }
    if (tag === "textarea" || element.isContentEditable) return "field";
    return "button";
  }

  /** The text of a label, without the field that can be inside it. */
  function labelText(element) {
    const label = element.labels?.[0]?.cloneNode(true);
    for (const field of label?.querySelectorAll("input, textarea, select") ??
      [])
      field.remove();
    return label?.textContent.trim();
  }

  function labelOf(element) {
    const byId = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => id && document.getElementById(id)?.textContent)
      .filter(Boolean)
      .join(" ");
    const isInput = ["input", "textarea", "select"].includes(tagOf(element));
    const isButton = kindOf(element) === "button";
    return short(
      element.getAttribute("aria-label") ||
        byId ||
        (isInput && labelText(element)) ||
        (isInput && isButton && element.value) ||
        (!isInput && element.innerText) ||
        element.getAttribute("placeholder") ||
        element.getAttribute("title") ||
        element.getAttribute("alt") ||
        element.querySelector("img[alt]")?.alt ||
        element.querySelector("svg title")?.textContent ||
        element.getAttribute("name"),
    );
  }

  const counted = new Map();
  const nameKey = (element) => `${kindOf(element)} ${labelOf(element)}`;

  /** Whether nothing else on the page has the same kind and label. */
  function isUnique(element) {
    const root = element.getRootNode();
    let counts = counted.get(root);
    if (!counts) {
      counts = new Map();
      for (const other of root.querySelectorAll(CONTROL))
        if (isShown(other)) {
          const key = nameKey(other);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      counted.set(root, counts);
    }
    return (counts.get(nameKey(element)) ?? 0) < 2;
  }

  /** What the icon of an element is called in the code of the page. */
  function iconOf(element) {
    const use = element.querySelector("use");
    const svg = element.querySelector("svg");
    const image =
      tagOf(element) === "input" ? element : element.querySelector("img");
    const source = image?.src ?? "";
    const classes = [element, ...element.querySelectorAll("svg, i, span")]
      .flatMap(({ classList }) => [...classList])
      .map(
        (name) => /^(?:lucide|fa|bi|ti|ri|mdi|ph|icon)-(.+)$/.exec(name)?.[1],
      )
      .filter(
        (name) => !/^(solid|regular|brands|icon|fw|[a-z]{2}|\d?x)$/.test(name),
      );
    const name = [
      (use?.getAttribute("href") ?? use?.getAttribute("xlink:href"))
        ?.split("#")[1]
        ?.replace(/^icon-/, ""),
      svg?.dataset.icon,
      ...classes,
      /^https?:/.test(source) &&
        source
          .split(/[?#]/)[0]
          .split("/")
          .pop()
          .replace(/\.\w+$/, ""),
      element.dataset.testid,
      element.id,
      // Others are made by a program, and say nothing.
    ].find((name) => name && /^[a-z][a-z_-]{1,30}(-\d{1,2})?$/i.test(name));
    return name ?? "";
  }

  /** The heading or first words of the row, card or list item around it. */
  function whereIs(element) {
    let around = element.parentElement;
    for (let level = 0; around && level < MAX_LEVELS; level++) {
      const headings = [...around.querySelectorAll(HEADING)].filter(
        (heading) => isShown(heading) && !element.contains(heading),
      );
      const isItem = around.matches(ITEM);
      // With several, nobody knows which one the element belongs to.
      if (headings.length === 1 || (isItem && headings.length > 0))
        return short(headings[0].innerText, 60);
      if (isItem || headings.length > 1) break;
      around = around.parentElement;
    }
    if (!around?.matches(ITEM)) return "";
    const texts = document.createTreeWalker(around, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const { data, parentElement: parent } = texts.currentNode;
      if (
        short(data) &&
        !element.contains(parent) &&
        !parent.closest(
          "button, select, textarea, script, style, [role='button']",
        ) &&
        isShown(parent)
      )
        return short(data, 60);
    }
    return "";
  }

  /** What tells an element from others, if its label does not. */
  function hintOf(element) {
    const label = labelOf(element);
    if (label && isUnique(element)) return { icon: "", where: "" };
    return { icon: label ? "" : iconOf(element), where: whereIs(element) };
  }

  /** What must not be filled in by an assistant. */
  function isPrivate(element) {
    const hint = element.getAttribute("autocomplete") ?? "";
    return (
      element.type === "password" ||
      /\bcc-|password|one-time-code/.test(hint) ||
      /card.?(number|no\b)|\bcvv\b|\bcvc\b/i.test(
        `${element.name ?? ""} ${element.id} ${labelOf(element)}`,
      )
    );
  }

  const canType = (element) =>
    TYPED.includes(tagOf(element)) ||
    element.isContentEditable ||
    (tagOf(element) === "input" && !NOT_TYPED.includes(element.type));

  function numberOf(element) {
    let number = state.numbers.get(element);
    if (!number) {
      number = ask.next++;
      state.numbers.set(element, number);
      state.elements.set(number, new WeakRef(element));
    }
    return number;
  }

  function stateOf(element) {
    const parts = [];
    const tag = tagOf(element);
    if (element.disabled) parts.push("disabled");
    if (element.checked || element.getAttribute("aria-checked") === "true")
      parts.push("on");
    if (element.getAttribute("aria-expanded") === "false") parts.push("closed");
    if (tag === "select") {
      parts.push(`is "${short(element.selectedOptions[0]?.label)}"`);
      const labels = [...element.options].map(({ label }) => short(label, 60));
      const more = labels.length - MAX_OPTIONS;
      parts.push(
        `can be: ${labels.slice(0, MAX_OPTIONS).join(" | ")}${more > 0 ? ` and ${more} more` : ""}`,
      );
    } else if (canType(element)) {
      if (isPrivate(element)) parts.push("only for the user");
      else {
        const value = element.value ?? element.innerText;
        if (value) parts.push(`has "${short(value)}"`);
      }
    }
    return parts.length > 0 ? `, ${parts.join(", ")}` : "";
  }

  function read() {
    let text = "";
    const add = (part) => {
      if (text.length < MAX_CHARS) text += part;
    };
    const visit = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        add(node.data.replace(/\s+/g, " "));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = tagOf(node);
      if (/^(script|style|noscript|template|svg|head)$/.test(tag)) return;
      // The options of a closed list are not visible, but it says what they are.
      if (!isShown(node) && getComputedStyle(node).display !== "contents")
        return;
      if (tag === "br") return add("\n");
      if (tag === "img") return add(node.alt ? ` (image: ${node.alt}) ` : "");
      if (tag === "iframe") {
        const inner = pageIn(node);
        const { width, height } = node.getBoundingClientRect();
        if (width < MIN_FRAME_PIXELS || height < MIN_FRAME_PIXELS) return;
        if (!inner) {
          const url = URL.parse(node.src);
          const address =
            url && url.href.length <= MAX_FRAME_URL_CHARS
              ? url.href
              : url?.host;
          return add(
            ` (a page of another site is shown here: ${address || "no address"}) `,
          );
        }
        add("\n");
        if (inner.body) visit(inner.body);
        add("\n");
        return;
      }
      if (node.matches(CONTROL) && node.type !== "hidden") {
        const label = labelOf(node);
        const { icon, where } = hintOf(node);
        add(
          ` [${numberOf(node)} ${kindOf(node)}${label ? ` "${label}"` : ""}${icon ? `, icon "${icon}"` : ""}${where ? `, in "${where}"` : ""}${stateOf(node)}] `,
        );
        return;
      }
      const isBlock = !/^(inline|contents)/.test(
        getComputedStyle(node).display,
      );
      const isCell = tag === "td" || tag === "th";
      if (isBlock && !isCell) add("\n");
      if (/^h[1-6]$/.test(tag)) add(`${"#".repeat(Number(tag[1]))} `);
      if (tag === "li") add("- ");
      const children =
        tag === "slot" && node.assignedNodes().length > 0
          ? node.assignedNodes()
          : (node.shadowRoot ?? node).childNodes;
      for (const child of children) visit(child);
      if (isCell) add(" | ");
      else if (isBlock) add("\n");
    };
    if (document.body) visit(document.body);
    return text
      .replace(/[^\S\n]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function find() {
    const element = state.elements.get(ask.number)?.deref();
    if (!element?.isConnected)
      throw new Error(
        `There is no element ${ask.number} on the page now. Use action "read" to see what is there.`,
      );
    return element;
  }

  const describe = (element) => ({
    kind: kindOf(element),
    label: labelOf(element),
    ...hintOf(element),
    canType: canType(element),
    isPrivate: canType(element) && isPrivate(element),
    isDisabled: Boolean(element.disabled),
  });

  /** Where the page in a frame begins. */
  function cornerOf(frame) {
    const { left, top } = frame.getBoundingClientRect();
    const { paddingLeft, paddingTop } = getComputedStyle(frame);
    return {
      left: left + frame.clientLeft + parseFloat(paddingLeft),
      top: top + frame.clientTop + parseFloat(paddingTop),
    };
  }

  /** The innermost element at a point, also inside components and frames. */
  function elementAt(x, y, root = document) {
    const found = root.elementFromPoint(x, y);
    if (!found) return found;
    const inner = pageIn(found);
    if (inner) {
      const { left, top } = cornerOf(found);
      return elementAt(x - left, y - top, inner) ?? found;
    }
    // A component that is itself at this point gives itself.
    return found.shadowRoot && found.shadowRoot !== root
      ? (elementAt(x, y, found.shadowRoot) ?? found)
      : found;
  }

  /** What has the keyboard, or nothing in particular. */
  function focused() {
    let found = document.activeElement;
    for (;;) {
      const inner = (found && pageIn(found)) ?? found?.shadowRoot;
      if (!inner?.activeElement) break;
      found = inner.activeElement;
    }
    return found && tagOf(found) !== "body" ? describe(found) : null;
  }

  /** Whether a click on one arrives at the other. */
  function isInside(inner, outer) {
    for (let node = inner; node; node = node.parentNode ?? node.host)
      if (node === outer) return true;
    return false;
  }

  /** Where an element is on the screen, and what a click there arrives at. */
  function spotOf(element) {
    // A link over two lines has nothing in the middle of its outline.
    let { left, top, width, height } =
      [...element.getClientRects()].find((box) => box.width && box.height) ??
      element.getBoundingClientRect();
    let view = element.ownerDocument.defaultView;
    while (view && view !== globalThis) {
      const corner = cornerOf(view.frameElement);
      left += corner.left;
      top += corner.top;
      view = view.parent;
    }
    const x = left + width / 2;
    const y = top + height / 2;
    const there = elementAt(x, y);
    const isFree =
      isInside(there, element) ||
      [...(element.labels ?? [])].some((label) => isInside(there, label));
    return { left, top, x, y, there, isFree };
  }

  function place(element) {
    element.scrollIntoView({ block: "center", behavior: "instant" });
    const { x, y, there, isFree } = spotOf(element);
    if (there && !isFree)
      throw new Error(
        `${short(there.innerText, 80) ? `"${short(there.innerText, 80)}"` : "Something else"} is in front of that element. Close it first, or use another element.`,
      );
    return { x, y };
  }

  /** Writes the numbers of the elements over the page, for a picture. */
  function mark() {
    read();
    const layer = document.createElement("div");
    // On top of everything, also of an open dialog.
    layer.popover = "manual";
    layer.style.cssText =
      "all: initial; display: block; position: fixed; inset: 0; width: 100vw; height: 100vh; overflow: hidden; pointer-events: none; z-index: 2147483647";
    const inside = layer.attachShadow({ mode: "closed" });
    for (const [number, reference] of state.elements) {
      const element = reference.deref();
      if (!element?.isConnected) {
        state.elements.delete(number);
        continue;
      }
      if (!isShown(element)) continue;
      const { left, top, there, isFree } = spotOf(element);
      if (!there || !isFree) continue;
      const label = document.createElement("span");
      label.textContent = number;
      // Half outside the corner, so that it does not hide the first letter.
      label.style.cssText = `position: absolute; left: ${Math.max(left - 8, 0)}px; top: ${Math.max(top - 8, 0)}px; padding: 0 3px; font: bold 11px/14px sans-serif; color: white; background: #c2185b; border-radius: 3px`;
      inside.append(label);
    }
    document.documentElement.append(layer);
    layer.showPopover?.();
    state.layer = layer;
    return { next: ask.next };
  }

  function choose(element) {
    const wanted = ask.text.trim().toLowerCase();
    const options = [...element.options];
    const option =
      options.find(({ label }) => label.trim().toLowerCase() === wanted) ??
      options.find(({ value }) => value.toLowerCase() === wanted);
    if (!option)
      throw new Error(
        `It has no choice "${ask.text}". It has: ${options
          .slice(0, MAX_OPTIONS)
          .map(({ label }) => short(label, 60))
          .join(" | ")}`,
      );
    option.selected = true;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return "chosen";
  }

  /** Selects what is in a field, so that typing replaces it. */
  function focus(element) {
    if (tagOf(element) === "select") return choose(element);
    element.scrollIntoView({ block: "center", behavior: "instant" });
    element.focus();
    // These have their own parts to type in, and take a value as a whole.
    if (/^(date|time|month|week|datetime-local)$/.test(element.type)) {
      element.value = ask.text;
      if (element.value !== ask.text)
        throw new Error(
          `The page does not take "${ask.text}" here. Write a date as 2026-01-31 and a time as 14:30.`,
        );
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      return "chosen";
    }
    if (element.select) element.select();
    else
      element.ownerDocument.defaultView
        .getSelection()
        .selectAllChildren(element);
    return "focused";
  }

  switch (ask.action) {
    case "read":
      return {
        title: document.title,
        text: read(),
        next: ask.next,
        asked: allPages().flatMap(
          ({ defaultView }) => defaultView?.__harness?.asked.splice(0) ?? [],
        ),
      };
    case "describe":
      return describe(find());
    case "focused":
      return focused();
    case "mark":
      return mark();
    case "unmark":
      state.layer?.remove();
      return;
    case "place":
      return place(find());
    case "focus":
      return focus(find());
    case "state":
      return {
        url: location.href,
        isReady: allPages().every(
          ({ readyState }) => readyState === "complete",
        ),
        size: allPages().reduce(
          (sum, { body }) => sum + (body?.innerText.length ?? 0),
          0,
        ),
      };
    case "back":
      return history.back();
    case "scroll":
      return scrollTo(0, document.documentElement.scrollHeight);
  }
}
