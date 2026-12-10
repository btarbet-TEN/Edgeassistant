(() => {
  "use strict";
  const script = document.currentScript;
  if (!script?.src || document.querySelector("[data-edge-assistant-widget]")) return;

  const origin = new URL(script.src).origin;
  const title = "Elementary Music EDGE® Assistant";
  const host = document.createElement("div");
  host.dataset.edgeAssistantWidget = "";
  const root = host.attachShadow({ mode: "open" });
  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = origin + "/widget.css";
  root.append(stylesheet);

  const container = document.createElement("div");
  container.className = "widget";
  container.hidden = true;
  const launcher = document.createElement("button");
  launcher.type = "button";
  launcher.className = "launcher";
  const avatar = document.createElement("img");
  avatar.alt = "";
  avatar.src = origin + "/avatar.png";
  avatar.addEventListener("error", () => { avatar.src = origin + "/avatar-placeholder.svg"; }, { once: true });
  launcher.append(avatar);

  const panel = document.createElement("section");
  panel.id = "edge-chat-panel";
  panel.hidden = true;
  panel.setAttribute("aria-label", title);
  launcher.setAttribute("aria-controls", panel.id);

  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "dismiss";
  dismiss.textContent = "×";
  dismiss.setAttribute("aria-label", "Close assistant");

  const frame = document.createElement("iframe");
  frame.title = title;
  frame.referrerPolicy = "strict-origin-when-cross-origin";

  function setOpen(open) {
    if (open && !frame.hasAttribute("src")) frame.src = origin + "/?placement=widget";
    panel.hidden = !open;
    launcher.setAttribute("aria-expanded", String(open));
    launcher.setAttribute("aria-label", (open ? "Close " : "Open ") + title);
    if (open) dismiss.focus();
    else launcher.focus();
  }

  launcher.setAttribute("aria-expanded", "false");
  launcher.setAttribute("aria-label", "Open " + title);
  launcher.addEventListener("click", () => setOpen(panel.hidden));
  dismiss.addEventListener("click", () => setOpen(false));
  container.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) setOpen(false);
  });

  window.addEventListener("message", (event) => {
    if (event.source === frame.contentWindow && event.origin === origin &&
        event.data === "edge-assistant:close" && !panel.hidden) setOpen(false);
  });

  panel.append(dismiss, frame);
  container.append(panel, launcher);
  root.append(container);
  stylesheet.addEventListener("load", () => { container.hidden = false; }, { once: true });
  (document.body || document.documentElement).append(host);
})();
