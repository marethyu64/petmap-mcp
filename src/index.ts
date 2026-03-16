// ============================================================
// MCP Server: GitHub + ClickUp + Presenton + Miro
// ============================================================
// Tools:
//   1. Fetch recent GitHub commits
//   2. Fetch ClickUp tasks and match them to commits
//   3. Generate presentations via Presenton cloud API
//   4. Create Miro boards with diagrams and sticky notes
//   5. Full pipeline: commits → tasks → presentation + board
// ============================================================

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// -----------------------------------------------------------
// CONFIG — set these in your .env file
// -----------------------------------------------------------
const GITHUB_TOKEN = process.env.GITHUB_TOKEN!;
const CLICKUP_TOKEN = process.env.CLICKUP_TOKEN!;
const PRESENTON_API_KEY = process.env.PRESENTON_API_KEY!;
const MIRO_TOKEN = process.env.MIRO_TOKEN!;

const MIRO_BASE = "https://api.miro.com/v2";
const PRESENTON_BASE = "https://api.presenton.ai";

// -----------------------------------------------------------
// HELPER: GitHub API
// -----------------------------------------------------------
async function fetchGitHubCommits(owner: string, repo: string, since?: string, maxCount = 30) {
  const url = new URL(`https://api.github.com/repos/${owner}/${repo}/commits`);
  if (since) url.searchParams.set("since", since);
  url.searchParams.set("per_page", String(maxCount));

  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!res.ok) throw new Error(`GitHub API error: ${res.status} ${await res.text()}`);
  const commits = await res.json();

  return commits.map((c: any) => ({
    sha: c.sha.slice(0, 7),
    message: c.commit.message,
    author: c.commit.author.name,
    date: c.commit.author.date,
    url: c.html_url,
  }));
}

// -----------------------------------------------------------
// HELPER: ClickUp API
// -----------------------------------------------------------
async function fetchClickUpTasks(listId: string, statuses?: string[]) {
  const url = new URL(`https://api.clickup.com/api/v2/list/${listId}/task`);
  if (statuses) statuses.forEach((s) => url.searchParams.append("statuses[]", s));
  url.searchParams.set("include_closed", "true");

  const res = await fetch(url.toString(), {
    headers: { Authorization: CLICKUP_TOKEN },
  });
  if (!res.ok) throw new Error(`ClickUp API error: ${res.status} ${await res.text()}`);
  const data = await res.json();

  return data.tasks.map((t: any) => ({
    id: t.id,
    name: t.name,
    status: t.status.status,
    assignees: t.assignees.map((a: any) => a.username),
    tags: t.tags.map((tag: any) => tag.name),
    url: t.url,
    date_closed: t.date_closed,
    custom_id: t.custom_id,
  }));
}

// -----------------------------------------------------------
// HELPER: Match commits to tasks
// -----------------------------------------------------------
function matchCommitsToTasks(commits: any[], tasks: any[]): { task: any; commits: any[] }[] {
  const matched: Map<string, { task: any; commits: any[] }> = new Map();
  for (const task of tasks) matched.set(task.id, { task, commits: [] });

  for (const commit of commits) {
    const msg = commit.message.toLowerCase();
    for (const task of tasks) {
      const ids = [task.custom_id?.toLowerCase(), task.id.toLowerCase(), task.name.toLowerCase()].filter(Boolean);
      if (ids.some((id: string) => msg.includes(id) || msg.includes(`#${id}`))) {
        matched.get(task.id)!.commits.push(commit);
      }
    }
  }
  return Array.from(matched.values());
}

// -----------------------------------------------------------
// HELPER: Presenton Cloud API
// -----------------------------------------------------------
async function createPresentation(
  content: string,
  opts: { instructions?: string; nSlides?: number; template?: string; language?: string; exportAs?: string } = {}
) {
  const res = await fetch(`${PRESENTON_BASE}/api/v1/ppt/presentation/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${PRESENTON_API_KEY}`,
    },
    body: JSON.stringify({
      content,
      ...(opts.instructions && { instructions: opts.instructions }),
      n_slides: opts.nSlides ?? 10,
      template: opts.template ?? "general",
      language: opts.language ?? "English",
      export_as: opts.exportAs ?? "pptx",
    }),
  });
  if (!res.ok) throw new Error(`Presenton API error: ${res.status} ${await res.text()}`);
  return await res.json();
}

// -----------------------------------------------------------
// HELPER: Miro API
// -----------------------------------------------------------
async function miroFetch(path: string, method = "GET", body?: any) {
  const res = await fetch(`${MIRO_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${MIRO_TOKEN}`,
      "Content-Type": "application/json",
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`Miro API error: ${res.status} ${await res.text()}`);
  return await res.json();
}

async function miroCreateBoard(name: string, description?: string) {
  return miroFetch("/boards", "POST", { name, description });
}

async function miroCreateStickyNote(
  boardId: string, content: string,
  opts: { x?: number; y?: number; color?: string } = {}
) {
  return miroFetch(`/boards/${boardId}/sticky_notes`, "POST", {
    data: { content, shape: "square" },
    style: { fillColor: opts.color ?? "light_yellow" },
    position: { origin: "center", x: opts.x ?? 0, y: opts.y ?? 0 },
  });
}

async function miroCreateShape(
  boardId: string, content: string, shape: string,
  opts: { x?: number; y?: number; width?: number; height?: number; color?: string } = {}
) {
  return miroFetch(`/boards/${boardId}/shapes`, "POST", {
    data: { content, shape },
    style: { fillColor: opts.color ?? "#4262ff", fontColor: "#ffffff", borderColor: "#4262ff" },
    position: { origin: "center", x: opts.x ?? 0, y: opts.y ?? 0 },
    geometry: { width: opts.width ?? 200, height: opts.height ?? 100 },
  });
}

async function miroCreateConnector(boardId: string, startId: string, endId: string, caption?: string) {
  return miroFetch(`/boards/${boardId}/connectors`, "POST", {
    startItem: { id: startId },
    endItem: { id: endId },
    shape: "elbowed",
    ...(caption && { captions: [{ content: caption }] }),
    style: { strokeColor: "#4262ff", strokeWidth: 2 },
  });
}

async function miroCreateFrame(
  boardId: string, title: string,
  opts: { x?: number; y?: number; width?: number; height?: number } = {}
) {
  return miroFetch(`/boards/${boardId}/frames`, "POST", {
    data: { title, type: "freeform" },
    position: { origin: "center", x: opts.x ?? 0, y: opts.y ?? 0 },
    geometry: { width: opts.width ?? 800, height: opts.height ?? 600 },
  });
}

async function miroGetBoardItems(boardId: string, type?: string) {
  const path = type ? `/boards/${boardId}/items?type=${type}` : `/boards/${boardId}/items`;
  return miroFetch(path);
}

// -----------------------------------------------------------
// MCP SERVER
// -----------------------------------------------------------
const server = new McpServer({
  name: "sprint-tools",
  version: "2.0.0",
});

// =====================
// TOOL 1: Get GitHub Commits
// =====================
server.tool(
  "get_github_commits",
  "Fetch recent commits from a GitHub repository",
  {
    owner: z.string().describe("GitHub repo owner"),
    repo: z.string().describe("GitHub repo name"),
    since: z.string().optional().describe("ISO date — only commits after this date"),
    max_count: z.number().optional().describe("Max commits to fetch (default 30)"),
  },
  async ({ owner, repo, since, max_count }) => {
    const commits = await fetchGitHubCommits(owner, repo, since, max_count);
    return { content: [{ type: "text", text: JSON.stringify(commits, null, 2) }] };
  }
);

// =====================
// TOOL 2: Get ClickUp Tasks
// =====================
server.tool(
  "get_clickup_tasks",
  "Fetch tasks from a ClickUp list",
  {
    list_id: z.string().describe("The ClickUp list ID"),
    statuses: z.array(z.string()).optional().describe("Filter by statuses"),
  },
  async ({ list_id, statuses }) => {
    const tasks = await fetchClickUpTasks(list_id, statuses);
    return { content: [{ type: "text", text: JSON.stringify(tasks, null, 2) }] };
  }
);

// =====================
// TOOL 3: Match Commits to Tasks
// =====================
server.tool(
  "match_commits_to_tasks",
  "Cross-reference GitHub commits with ClickUp tasks to see which commits relate to which tasks",
  {
    owner: z.string().describe("GitHub repo owner"),
    repo: z.string().describe("GitHub repo name"),
    list_id: z.string().describe("ClickUp list ID"),
    since: z.string().optional().describe("Only commits after this ISO date"),
    statuses: z.array(z.string()).optional().describe("Filter ClickUp tasks by status"),
  },
  async ({ owner, repo, list_id, since, statuses }) => {
    const [commits, tasks] = await Promise.all([
      fetchGitHubCommits(owner, repo, since),
      fetchClickUpTasks(list_id, statuses),
    ]);
    const matches = matchCommitsToTasks(commits, tasks);
    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          total_commits: commits.length,
          total_tasks: tasks.length,
          tasks_with_commits: matches.filter((m) => m.commits.length > 0).length,
          unmatched_commits: commits.filter((c: any) => !matches.some((m) => m.commits.includes(c))).length,
          details: matches,
        }, null, 2),
      }],
    };
  }
);

// =====================
// TOOL 4: Create Presentation (Presenton)
// =====================
server.tool(
  "create_presentation",
  "Generate a slideshow presentation using Presenton. Returns a download link (PPTX/PDF) and an edit link to tweak it in the browser.",
  {
    content: z.string().describe("The text content for the presentation — facts, bullet points, or a descriptive prompt"),
    instructions: z.string().optional().describe("Style/structure instructions (e.g., 'professional tone, start with executive summary')"),
    n_slides: z.number().optional().describe("Number of slides (default 10)"),
    template: z.string().optional().describe("Template name (default 'general')"),
    export_as: z.enum(["pptx", "pdf"]).optional().describe("Export format (default 'pptx')"),
  },
  async ({ content, instructions, n_slides, template, export_as }) => {
    const result = await createPresentation(content, {
      instructions, nSlides: n_slides, template, exportAs: export_as,
    });
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);

// =====================
// TOOL 5: Create Miro Board
// =====================
server.tool(
  "create_miro_board",
  "Create a new Miro board",
  {
    name: z.string().describe("Board name"),
    description: z.string().optional().describe("Board description"),
  },
  async ({ name, description }) => {
    const board = await miroCreateBoard(name, description);
    return { content: [{ type: "text", text: JSON.stringify(board, null, 2) }] };
  }
);

// =====================
// TOOL 6: Add Items to Miro Board
// =====================
server.tool(
  "add_miro_items",
  "Add sticky notes, shapes, frames, and connectors to a Miro board",
  {
    board_id: z.string().describe("Miro board ID"),
    items: z.array(
      z.object({
        type: z.enum(["sticky_note", "shape", "frame"]).describe("Item type"),
        content: z.string().describe("Text content"),
        shape: z.string().optional().describe("Shape type (rectangle, round_rectangle, circle, diamond, triangle)"),
        x: z.number().optional(), y: z.number().optional(),
        width: z.number().optional(), height: z.number().optional(),
        color: z.string().optional().describe("Fill color"),
      })
    ).describe("Items to create"),
    connectors: z.array(
      z.object({
        from_index: z.number().describe("Start item index"),
        to_index: z.number().describe("End item index"),
        caption: z.string().optional(),
      })
    ).optional().describe("Connectors between items (by index)"),
  },
  async ({ board_id, items, connectors }) => {
    const created: any[] = [];
    for (const item of items) {
      let r: any;
      if (item.type === "sticky_note") r = await miroCreateStickyNote(board_id, item.content, { x: item.x, y: item.y, color: item.color });
      else if (item.type === "shape") r = await miroCreateShape(board_id, item.content, item.shape ?? "round_rectangle", { x: item.x, y: item.y, width: item.width, height: item.height, color: item.color });
      else if (item.type === "frame") r = await miroCreateFrame(board_id, item.content, { x: item.x, y: item.y, width: item.width, height: item.height });
      created.push(r);
    }
    const createdConns: any[] = [];
    if (connectors) {
      for (const c of connectors) {
        const s = created[c.from_index]?.id, e = created[c.to_index]?.id;
        if (s && e) createdConns.push(await miroCreateConnector(board_id, s, e, c.caption));
      }
    }
    return { content: [{ type: "text", text: JSON.stringify({ created_items: created, created_connectors: createdConns }, null, 2) }] };
  }
);

// =====================
// TOOL 7: Get Miro Board Items
// =====================
server.tool(
  "get_miro_board_items",
  "Retrieve items from a Miro board, optionally filtered by type",
  {
    board_id: z.string().describe("Miro board ID"),
    type: z.string().optional().describe("Filter by type (sticky_note, shape, frame, connector)"),
  },
  async ({ board_id, type }) => {
    const items = await miroGetBoardItems(board_id, type);
    return { content: [{ type: "text", text: JSON.stringify(items, null, 2) }] };
  }
);

// =====================
// TOOL 8: Visualize Sprint on Miro
// =====================
server.tool(
  "visualize_sprint_on_miro",
  "Fetch commits + tasks, then create a visual sprint board on Miro with color-coded task shapes and commit sticky notes linked by connectors",
  {
    owner: z.string(), repo: z.string(), list_id: z.string(),
    board_id: z.string().optional().describe("Existing board ID (creates new if omitted)"),
    board_name: z.string().optional(),
    since: z.string().optional(),
  },
  async ({ owner, repo, list_id, board_id, board_name, since }) => {
    const [commits, tasks] = await Promise.all([
      fetchGitHubCommits(owner, repo, since),
      fetchClickUpTasks(list_id),
    ]);
    const matches = matchCommitsToTasks(commits, tasks);

    let boardId: string = board_id ?? "";
    let boardUrl = "";
    if (!boardId) {
      const board = await miroCreateBoard(board_name ?? `Sprint Board — ${owner}/${repo}`, `Auto-generated | ${new Date().toLocaleDateString()}`);
      boardId = board.id; boardUrl = board.viewLink;
    }

    await miroCreateFrame(boardId, "Sprint Overview", { x: 0, y: 0, width: 2400, height: 1600 });

    const COL_W = 350, SX = -900, SY = -500;
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      if (m.commits.length === 0) continue;
      const col = i % 6, row = Math.floor(i / 6);
      const bx = SX + col * COL_W, by = SY + row * 800;
      const color = m.task.status === "complete" ? "#00c875" : m.task.status === "in progress" ? "#fdab3d" : "#4262ff";
      const shape = await miroCreateShape(boardId, `<b>${m.task.name}</b><br/>${m.task.status}`, "round_rectangle", { x: bx, y: by, width: 280, height: 80, color });
      for (let j = 0; j < m.commits.length; j++) {
        const sticky = await miroCreateStickyNote(boardId, `${m.commits[j].sha}: ${m.commits[j].message.slice(0, 80)}`, { x: bx, y: by + 120 + j * 130, color: "light_blue" });
        await miroCreateConnector(boardId, shape.id, sticky.id);
      }
    }

    return { content: [{ type: "text", text: JSON.stringify({ board_id: boardId, board_url: boardUrl, tasks_visualized: matches.filter((m) => m.commits.length > 0).length, total_commits: commits.length, total_tasks: tasks.length }, null, 2) }] };
  }
);

// =====================
// TOOL 9: Full Pipeline — Commits → Tasks → Presentation + Miro Board
// =====================
server.tool(
  "sprint_report_full",
  "End-to-end: fetches GitHub commits, matches to ClickUp tasks, generates a Presenton presentation AND creates a Miro board visualization",
  {
    owner: z.string(), repo: z.string(), list_id: z.string(),
    since: z.string().optional().describe("Start date for commits (ISO)"),
    n_slides: z.number().optional().describe("Number of presentation slides"),
    template: z.string().optional().describe("Presenton template name"),
    miro_board_id: z.string().optional().describe("Existing Miro board ID"),
    miro_board_name: z.string().optional(),
    presentation_title: z.string().optional(),
  },
  async (args) => {
    const { owner, repo, list_id, since, n_slides, template, miro_board_id, miro_board_name, presentation_title } = args;

    // Fetch & match
    const [commits, tasks] = await Promise.all([fetchGitHubCommits(owner, repo, since), fetchClickUpTasks(list_id)]);
    const matches = matchCommitsToTasks(commits, tasks);
    const tasksWithWork = matches.filter((m) => m.commits.length > 0);
    const unmatchedCommits = commits.filter((c: any) => !matches.some((m) => m.commits.includes(c)));

    // Build presentation content
    const title = presentation_title ?? `Sprint Report — ${owner}/${repo}`;
    const dateRange = since ? `From ${new Date(since).toLocaleDateString()} to ${new Date().toLocaleDateString()}` : `As of ${new Date().toLocaleDateString()}`;
    let slideContent = `${title}\n${dateRange}\n\nSummary: ${commits.length} commits across ${tasks.length} tasks. ${tasksWithWork.length} tasks have associated commits.\n\n`;
    for (const m of tasksWithWork) {
      slideContent += `Task: ${m.task.name} (${m.task.status})\nCommits:\n`;
      for (const c of m.commits) slideContent += `- ${c.sha}: ${c.message} (by ${c.author})\n`;
      slideContent += "\n";
    }
    if (unmatchedCommits.length > 0) {
      slideContent += `Other commits not linked to tasks:\n`;
      for (const c of unmatchedCommits) slideContent += `- ${c.sha}: ${c.message} (by ${c.author})\n`;
    }

    // Generate presentation
    const presentation = await createPresentation(slideContent, {
      instructions: "Create a professional sprint report. Start with an executive summary slide, then one slide per task with its commits, and end with a summary/next steps slide.",
      nSlides: n_slides ?? Math.min(tasksWithWork.length + 3, 15),
      template: template ?? "general",
    });

    // Create Miro board
    let boardId: string = miro_board_id ?? "";
    let boardUrl = "";
    if (!boardId) {
      const board = await miroCreateBoard(miro_board_name ?? `Sprint Board — ${owner}/${repo}`, `Auto-generated | ${dateRange}`);
      boardId = board.id; boardUrl = board.viewLink;
    }

    await miroCreateFrame(boardId, "Sprint Overview", { x: 0, y: 0, width: 2400, height: 1600 });
    const COL_W = 350, SX = -900, SY = -500;
    for (let i = 0; i < tasksWithWork.length; i++) {
      const m = tasksWithWork[i];
      const col = i % 6, row = Math.floor(i / 6);
      const bx = SX + col * COL_W, by = SY + row * 800;
      const color = m.task.status === "complete" ? "#00c875" : m.task.status === "in progress" ? "#fdab3d" : "#4262ff";
      const shape = await miroCreateShape(boardId, `<b>${m.task.name}</b><br/>${m.task.status}`, "round_rectangle", { x: bx, y: by, width: 280, height: 80, color });
      for (let j = 0; j < m.commits.length; j++) {
        const sticky = await miroCreateStickyNote(boardId, `${m.commits[j].sha}: ${m.commits[j].message.slice(0, 80)}`, { x: bx, y: by + 120 + j * 130, color: "light_blue" });
        await miroCreateConnector(boardId, shape.id, sticky.id);
      }
    }

    return {
      content: [{
        type: "text",
        text: JSON.stringify({
          presentation: {
            id: presentation.presentation_id,
            download_url: presentation.path,
            edit_url: presentation.edit_path,
            credits_used: presentation.credits_consumed,
          },
          miro_board: { board_id: boardId, board_url: boardUrl },
          summary: { total_commits: commits.length, total_tasks: tasks.length, tasks_with_commits: tasksWithWork.length, unmatched_commits: unmatchedCommits.length },
        }, null, 2),
      }],
    };
  }
);

// -----------------------------------------------------------
// START
// -----------------------------------------------------------
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Sprint Tools MCP server running (GitHub + ClickUp + Presenton + Miro)");
}

main().catch((err) => { console.error("Fatal:", err); process.exit(1); });