// One sheet per invocation. The original buttons own the action and its safeguards.
export function showRowActions(opener, actions) {
  const sheet = document.createElement("dialog");
  sheet.className = "row-action-sheet";
  const title = document.createElement("h2");
  title.id = "row-action-title";
  title.textContent = opener.getAttribute("aria-label");
  sheet.setAttribute("aria-labelledby", title.id);
  sheet.append(title);
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action.getAttribute("aria-label") || action.textContent;
    button.disabled = action.disabled;
    if (action.matches(".danger, [data-msg-act=rewind]")) button.className = "danger";
    button.addEventListener("click", () => {
      sheet.close();
      if (action.isConnected) action.click();
    });
    sheet.append(button);
  }
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = "取消";
  cancel.autofocus = true;
  cancel.addEventListener("click", () => sheet.close());
  sheet.append(cancel);
  sheet.addEventListener("click", (event) => {
    if (event.target !== sheet) return;
    const rect = sheet.getBoundingClientRect();
    if (event.clientY < rect.top || event.clientX < rect.left || event.clientX > rect.right) sheet.close();
  });
  sheet.addEventListener("keydown", (event) => {
    if (event.key === "Escape") event.stopPropagation();
  });
  sheet.addEventListener("close", () => sheet.remove(), { once: true });
  document.body.append(sheet);
  sheet.showModal();
}
