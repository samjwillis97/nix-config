import { drawPlate } from "./foundations/graphics.js?v=5";
import { samples } from "./register-data.js";
import { content } from "./site-content.js";

const chapter = document.querySelector("#navigation");
const page = chapter.querySelector("#journey");
const compact = chapter.querySelector("#compact-nav");
const contexts = chapter.querySelectorAll("[name=journey]");
const site = "#navigation/site";
const app = "#navigation/app";
const last = { site, app };
const states = ["Open", "Active", "Done"];
const tasks = samples.map(([id, project, name, state]) => ({
  id,
  project,
  name,
  state,
}));
const projects = [...new Set(tasks.map((task) => task.project))];
const siteProjects = [
  ...content.content.querySelectorAll(".sh-index .sh-directory div > a"),
];
const projectSlug = (link) =>
  new URL(link.dataset.source ?? link.href).pathname.split("/").pop();
const selected = (active) => (active ? ' aria-current="page"' : "");
const arrow = '<span aria-hidden="true">→</span>';
let currentTask;
let previousHash;
let switchingContext = false;
let lighting = "right";

// Use the same introduction, résumé and article as the composition study.
function siteContent(path, slug) {
  if (path === "resume") {
    const directory = content.content.querySelector(
      ".sh-index .sh-directory:last-child > div",
    );
    return `<h2>Résumé</h2><div class="sh-directory">${directory.outerHTML}</div>`;
  }
  if (path === "writing") {
    if (slug === "mountain") {
      const article = content.content
        .querySelector(".sh-reading")
        .cloneNode(true);
      article.hidden = false;
      article.querySelector("small").remove();
      article.querySelector(".folio").remove();
      article.querySelector("svg").replaceChildren();
      article.querySelector("button").id = "journey-light";
      return `<a class="sh-up" href="${site}/writing">← All writing</a>${article.outerHTML}`;
    }
    return `<h2>Writing</h2><a class="sh-route" href="${site}/writing/mountain">
      <b>How to print a mountain</b><small>Graphics / 01</small>${arrow}</a>`;
  }
  const project = siteProjects.find((link) => projectSlug(link) === slug);
  if (project) {
    const index = siteProjects.indexOf(project);
    const source = project.dataset.source ?? project.href;
    const explanation =
      slug === "httpcraft-mcp"
        ? `
      <h3>How it fits together</h3>
      <p>HttpCraft MCP connects an MCP client to the HttpCraft command-line tool. The server translates requests from the client, while the CLI runs the HTTP tests.</p>
      <ol class="sh-flow" aria-label="Request path">
        <li>MCP client</li><li>HttpCraft MCP</li><li>HttpCraft CLI</li>
      </ol>`
        : "";
    return `<a class="sh-up" href="${site}">← All projects</a>
      <div class="project-file">
        <small>Project 0${index + 1} / 0${siteProjects.length}</small>
        <h2>${project.querySelector("b").textContent}</h2>
        <p>${project.querySelector("span").textContent}</p>
        ${explanation}
        <a href="${source}">View source on GitHub ↗</a>
      </div>`;
  }
  const intro = content.content.querySelector(".sh-intro").cloneNode(true);
  intro.querySelector("svg").replaceChildren();
  const links = siteProjects.map((link) => {
    const destination = link.dataset.source
      ? arrow
      : '<span aria-hidden="true">↗</span>';
    return `<a class="sh-route" href="${link.getAttribute("href")}">${link.innerHTML}${destination}</a>`;
  });
  return `${intro.outerHTML}<h3>Small projects</h3>${links.join("")}`;
}

function sitePage(path, slug) {
  const destinations = [
    ["projects", "Projects"],
    ["writing", "Writing"],
    ["resume", "Résumé"],
  ];
  const active = destinations.some(([id]) => id === path) ? path : "projects";
  const links = destinations.map(
    ([id, label]) =>
      `<a href="${id === "projects" ? site : `${site}/${id}`}"${selected(id === active)}>${label}</a>`,
  );
  return `<article class="sh-site">
    <div class="sh-mast" role="navigation" aria-label="Personal site">
      <a class="sh-brand" href="${site}">Sam<span>.</span></a>${links.join("")}
    </div>${siteContent(active, slug)}</article>`;
}

function landscape() {
  const svg = page.querySelector("svg");
  if (!svg) {
    return;
  }
  const button = page.querySelector("#journey-light");
  if (button) {
    button.textContent =
      lighting === "right" ? "Light from left" : "Light from right";
    button.onclick = () => {
      lighting = lighting === "right" ? "left" : "right";
      landscape();
    };
  }
  svg.innerHTML = drawPlate("terrain", "dots", 0, true, {
    dark: document.body.classList.contains("dark"),
    light: button ? lighting : "right",
  });
}

// The project and status are part of the task URL, so Up returns to the same list.
function workbench(scope, filter, id) {
  const project = projects.find((name) => name.toLowerCase() === scope);
  const state = states.find((name) => name.toLowerCase() === filter);
  const base = `${app}/${project?.toLowerCase() ?? "all"}`;
  const list = `${base}/${state?.toLowerCase() ?? "all"}`;
  const scoped = tasks.filter((task) => !project || task.project === project);
  currentTask = scoped.find((task) => task.id === id);
  const rail = [undefined, ...projects].map((name) => {
    const count = tasks.filter((task) => !name || task.project === name).length;
    return `<a href="${app}/${name?.toLowerCase() ?? "all"}"${selected(name === project)}>
      ${name ?? "All projects"}<span>${count}</span></a>`;
  });
  const filters = [undefined, ...states].map(
    (name) =>
      `<a href="${base}/${name?.toLowerCase() ?? "all"}"${selected(state === name)}>${name ?? "All"}</a>`,
  );
  const visible = scoped.filter((task) => !state || task.state === state);
  const rows = visible.map(
    (task) => `<a class="sh-route" href="${list}/${task.id}">
    <small>${task.id}</small><b>${task.name}</b><span>${task.project}</span><span>${task.state}</span>${arrow}</a>`,
  );
  const empty = `<p>No ${state?.toLowerCase()} tasks. <a href="${base}">Show all tasks</a></p>`;
  const title = project ?? "All projects";
  const body = currentTask
    ? `<a class="sh-up" href="${list}">← ${title} / ${state ?? "All"} tasks</a>
    <div class="task-file">
      <small>${currentTask.project} / Task ${currentTask.id}</small>
      <h2>${currentTask.name}</h2>
      <fieldset class="sh-segments"><legend>Status</legend>${states
        .map(
          (name) => `
        <label><input type="radio" name="journey-state" value="${name}" ${name === currentTask.state ? "checked" : ""}><span>${name}</span></label>`,
        )
        .join("")}
      </fieldset>
      <p role="status" id="task-feedback"></p>
    </div>`
    : `<h2>${title}</h2>
      <div class="sh-filters" role="navigation" aria-label="Task status">${filters.join("")}</div>
      ${rows.join("") || empty}`;
  return `<article class="sh-workspace">
    <div class="sh-rail"><div class="sh-heading">Workbench<span>.</span></div>
      <div role="navigation" aria-label="Projects">${rail.join("")}</div>
      <small>Sample data · Resets on reload</small>
    </div>
    <div class="sh-workspace-body">${body}</div>
  </article>`;
}

function navigate() {
  if (chapter.hidden) {
    previousHash = null;
    return;
  }
  const [, context, ...parts] = location.hash.split("/");
  const application = context === "app";
  const key = application ? "app" : "site";
  last[key] = location.hash;
  for (const control of contexts) {
    control.checked = control.value === key;
  }
  page.innerHTML = application ? workbench(...parts) : sitePage(...parts);
  landscape();
  if (compact) {
    chapter.querySelector("#journey-rule").textContent = application
      ? "Keep the project in view."
      : "Keep the menu short.";
    chapter.querySelector("#journey-detail").textContent = application
      ? "Choose a project, filter its tasks and open one. The return link keeps both choices. On a phone the project list moves above the work."
      : "Projects, Writing and Résumé stay in the same order. Inside a project or a note, the return link leads to its index.";
    referenceLink();
  } else {
    page.dataset.direction = application ? "panel" : "quiet";
    const heading = page.querySelector("h2");
    heading.setAttribute("role", "heading");
    heading.setAttribute("aria-level", "1");
    for (const subheading of page.querySelectorAll(".sh-site h3")) {
      subheading.setAttribute("aria-level", "2");
    }
    document.title = `${heading.textContent} / ${application ? "Workbench" : "Sam"}`;
  }

  // Keep the destination visible without moving focus off the context selector.
  if (previousHash && !switchingContext) {
    const returning = [...page.querySelectorAll(".sh-route")].find(
      (link) => link.hash === previousHash,
    );
    const filter = page.querySelector(".sh-filters [aria-current]");
    const sameProject = previousHash.split("/")[2] === parts[0];
    const target =
      returning ?? (sameProject && filter ? filter : page.querySelector("h2"));
    if (target.tagName === "H2") {
      target.tabIndex = -1;
    }
    target.focus({ preventScroll: true });
    if (target.tagName === "A") {
      target.scrollIntoView({ block: "nearest" });
    } else if (page.getBoundingClientRect().top < 0) {
      page.scrollIntoView({ block: "start" });
    }
  }
  switchingContext = false;
  previousHash = location.hash;
}

for (const control of contexts) {
  control.onchange = () => {
    switchingContext = true;
    location.hash = last[control.value];
  };
}
page.onchange = (event) => {
  if (event.target.name !== "journey-state") {
    return;
  }
  currentTask.state = event.target.value;
  page.querySelector("#task-feedback").textContent =
    `Task ${currentTask.id} marked ${currentTask.state}.`;
};
function referenceLink() {
  const url = new URL("reference.html", location.href);
  url.hash = location.hash;
  if (document.body.classList.contains("dark")) {
    url.searchParams.set("finish", "dark");
  }
  chapter.querySelector("#full-preview").href = url.href;
}
if (compact) {
  compact.checked = params.get("phone") === "on";
  page.classList.toggle("compact", compact.checked);
  compact.onchange = () => {
    page.classList.toggle("compact", compact.checked);
    params.set("phone", compact.checked ? "on" : "off");
    remember();
  };
} else {
  const toggle = document.querySelector("#reference-finish");
  function setReferenceFinish(dark) {
    document.documentElement.dataset.finish = dark ? "dark" : "light";
    document.body.classList.toggle("dark", dark);
    toggle.textContent = dark ? "Light finish" : "Dark finish";
  }
  setReferenceFinish(
    new URL(location.href).searchParams.get("finish") === "dark",
  );
  toggle.onclick = () => {
    setReferenceFinish(!document.body.classList.contains("dark"));
    const url = new URL(location.href);
    url.searchParams.set("finish", document.documentElement.dataset.finish);
    history.replaceState(null, "", url);
  };
}
window.addEventListener("hashchange", navigate);
new MutationObserver(() => {
  landscape();
  if (compact) {
    referenceLink();
  }
}).observe(document.body, { attributes: true, attributeFilter: ["class"] });
navigate();
