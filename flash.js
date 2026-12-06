const select = document.querySelector("#version");
const board = document.querySelector("#board");
const confirm = document.querySelector("#confirm");
const install = document.querySelector("#install");
const button = document.querySelector("#install-button");
const details = document.querySelector("#version-details");
const status = document.querySelector("#flash-status");
let versions = [];
let boardVersions = [];
let ready = false;

function update() {
  const version = boardVersions[select.selectedIndex];
  button.disabled = !ready || !confirm.checked || !version;
  if (!version) return;
  install.setAttribute("manifest", version.manifest);
  details.replaceChildren(
    document.createTextNode(`Revision ${version.revision.slice(0, 7)} · ${version.published.slice(0, 10)} · `),
  );
  const link = document.createElement("a");
  link.href = version.releaseUrl;
  link.textContent = "Release notes";
  details.append(link);
}

function updateBoard() {
  confirm.checked = false;
  boardVersions = versions.filter((version) => version.board === board.value);
  select.replaceChildren(...boardVersions.map((version, index) => {
    const option = document.createElement("option");
    option.value = version.version;
    option.textContent = `${version.version}${index === 0 ? " (latest)" : ""}`;
    return option;
  }));
  select.disabled = !boardVersions.length;
  confirm.disabled = !boardVersions.length;
  details.replaceChildren();
  install.removeAttribute("manifest");
  if (!boardVersions.length) {
    select.add(new Option(board.value ? "No versions available" : "Select a controller model first", ""));
    status.textContent = board.value
      ? "No browser-installable releases are available for this model."
      : "Select the exact model printed on your controller.";
  } else {
    status.textContent = "Choose a version and confirm the safety notice to continue.";
  }
  update();
}

board.addEventListener("change", updateBoard);
select.addEventListener("change", update);
confirm.addEventListener("change", update);

try {
  if (!window.isSecureContext || !("serial" in navigator)) {
    throw new Error("Web Serial is unavailable. Use a supported desktop browser and HTTPS.");
  }
  const response = await fetch("./firmware-catalog.json", { cache: "no-cache" });
  if (!response.ok) throw new Error(`Could not load firmware versions (HTTP ${response.status}).`);
  versions = await response.json();
  if (!Array.isArray(versions)) throw new Error("The firmware catalog is invalid.");
  if (!versions.length) throw new Error("No browser-installable releases are available yet. Use the manual USB instructions above.");
  await import("https://unpkg.com/esp-web-tools@10.4.0/dist/web/install-button.js?module");
  board.disabled = false;
  ready = true;
  updateBoard();
} catch (error) {
  select.replaceChildren(new Option("No versions available", ""));
  status.textContent = `Installer unavailable: ${error.message}`;
}
