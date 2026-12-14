import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthoringDocsPage, DocsPage, DynamicOutcomeDetailPage, OutcomesPage, PublishPage } from "./App";
import type { DirectoryOutcomeDetail } from "./dynamic-outcome-detail";
import { fetchDiscoveryOutcomes } from "./discovery-data";
import type { DiscoveryOutcome } from "./discovery-data";
import { normalizeSource } from "./publish";
import { AgentProfilePage, AgentsPage } from "./agents";
import { agentProfiles, BUNDLE_SLUG, findAgentProfile } from "./agents-data";
import paymentLinks from "./payment-links.json" with { type: "json" };
import paidRecipes from "./paid-recipes.json" with { type: "json" };

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  window.history.pushState({}, "", "/");
  window.localStorage.removeItem("possible-theme");
  document.documentElement.removeAttribute("data-theme");
});

const baseOutcome: DiscoveryOutcome = {
  id: "fixture-1",
  databaseId: "00000000-0000-0000-0000-000000000001",
  slug: "possible-launch-film",
  title: "Possible Launch Film",
  summary: "A launch film explaining what agents can make.",
  prompt: "Create a launch film.",
  href: "/outcomes/view/?id=00000000-0000-0000-0000-000000000001",
  category: "video",
  sources: [{ kind: "product", id: "heygen/hyperframes", name: "HyperFrames", owner: "HeyGen", role: "primary" }],
  source: { kind: "product", id: "heygen/hyperframes", name: "HyperFrames", owner: "HeyGen", role: "primary" },
  requirements: [],
  publicationKind: "community",
  useCount: 0,
  likeCount: 0,
  publishedAt: "2026-08-24T00:00:00Z",
  catalogNumber: 1,
};

const heroActions = () => within(screen.getByRole("group", { name: "Use this result" }));

const seedOutcomes: DiscoveryOutcome[] = [
  baseOutcome,
  { ...baseOutcome, id: "fixture-2", title: "Lantern Rain: Quiet Soundtrack", summary: "A quiet original instrumental soundtrack.", prompt: "Compose a quiet soundtrack.", category: "audio", catalogNumber: 2 },
  {
    ...baseOutcome,
    id: "fixture-3",
    title: "Robot Snake CAD Prototype",
    summary: "An articulated robot CAD model.",
    prompt: "Create an articulated robot CAD model.",
    category: "cad",
    sources: [{ kind: "skill", id: "earthtojake/text-to-cad/skills/cad", name: "CAD", owner: "earthtojake/text-to-cad", role: "primary" }],
    source: { kind: "skill", id: "earthtojake/text-to-cad/skills/cad", name: "CAD", owner: "earthtojake/text-to-cad", role: "primary" },
    catalogNumber: 3,
  },
];

const detailFixture: DirectoryOutcomeDetail = {
  id: "00000000-0000-0000-0000-000000000001",
  title: "Possible Launch Film",
  summary: "A launch film explaining what agents can make.",
  about_markdown: "# Possible Launch Film\n\nA launch film explaining what agents can make.",
  prompt: "Create a launch film.",
  result_media_url: "https://example.com/film.mp4",
  poster_url: "https://example.com/poster.jpg",
  provider: "OpenAI",
  agent: "Codex",
  model: "GPT-5.6",
  author_name: "Fray Labs",
  author_url: "https://fraylabs.com",
  requirements: [],
  published_at: "2026-08-24T00:00:00Z",
  publication_kind: "community",
  source_locator: "fraylabs/possible-outcomes",
  source_url: "https://github.com/fraylabs/possible-outcomes",
  preview: { video: { src: "https://example.com/film.mp4", poster: "https://example.com/poster.jpg" } },
  inputs: [],
  artifacts: [{ type: "source", src: "https://example.com/source.zip", label: "Editable source", format: "zip" }],
};

describe("Possible website", () => {
  const outcomeFixture: DiscoveryOutcome[] = Array.from({ length: 12 }, (_, index) => ({
    ...seedOutcomes[index % seedOutcomes.length]!,
    id: `fixture-${index + 1}`,
    title: `Fixture Outcome ${index + 1}`,
    catalogNumber: index + 1,
    useCount: 12 - index,
  }));

  it("uses one ranked, visual Outcome directory as the homepage", async () => {
    const { container } = render(<OutcomesPage outcomesFixture={outcomeFixture} />);
    expect(screen.getByRole("heading", { name: "Skills our agents run. Yours can too.", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "All results", level: 2 })).toBeInTheDocument();
    expect(screen.getByText("Everything our skills and our agents made, with the exact prompt.")).toBeInTheDocument();
    expect(screen.queryByText("12 copies")).not.toBeInTheDocument();
    expect(Array.from(container.querySelectorAll(".nav-links a")).map((link) => link.textContent)).toEqual(["Skills", "Results", "Docs"]);
    expect(screen.queryByRole("heading", { name: "Most copied Outcomes" })).not.toBeInTheDocument();
    expect(container.querySelectorAll(".home-outcome-fallback").length).toBeGreaterThan(0);
    expect(screen.getAllByText("HyperFrames").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/product · HeyGen/i).length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.home-result-row[data-featured="true"]')).toHaveLength(3);
    expect(screen.getAllByRole("article")).toHaveLength(10);
    expect(screen.getAllByRole("navigation", { name: "Result pages" })).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Next Result page" }));
    expect(screen.getByRole("heading", { name: "Fixture Outcome 11" })).toBeInTheDocument();
    expect((await axe(container)).violations).toHaveLength(0);
  });

  it("turns ordinary searches into related visual results", async () => {
    render(<OutcomesPage outcomesFixture={seedOutcomes} />);
    await userEvent.type(screen.getByRole("searchbox", { name: "What would you like to make?" }), "quiet soundtrack");
    expect(within(screen.getByRole("region", { name: "Result list" })).getByRole("heading", { name: /Lantern Rain/i })).toBeInTheDocument();
  });

  it("keeps a site-wide theme preference and can return to the system theme", async () => {
    render(<OutcomesPage outcomesFixture={seedOutcomes} />);
    const theme = screen.getByRole("combobox", { name: "Theme" });

    await userEvent.selectOptions(theme, "dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(window.localStorage.getItem("possible-theme")).toBe("dark");

    await userEvent.selectOptions(theme, "system");
    expect(document.documentElement.dataset.theme).toBe("system");
    expect(window.localStorage.getItem("possible-theme")).toBeNull();
  });

  it("filters Outcomes by understandable capability categories", async () => {
    render(<OutcomesPage outcomesFixture={seedOutcomes} />);
    await userEvent.click(screen.getByRole("button", { name: "CAD" }));
    const results = screen.getByRole("region", { name: "Result list" });
    expect(within(results).getByRole("heading", { name: /Robot Snake CAD Prototype/i })).toBeInTheDocument();
    expect(within(results).queryByRole("heading", { name: /Launch Film/i })).not.toBeInTheDocument();
  });

  it("uses Product and Skill labels as shareable leaderboard filters", async () => {
    render(<OutcomesPage outcomesFixture={seedOutcomes} />);
    await userEvent.click(screen.getAllByRole("button", { name: "Filter by product HyperFrames" })[0]!);
    const results = screen.getByRole("region", { name: "Result list" });
    expect(within(results).getByRole("heading", { name: /Possible Launch Film/i })).toBeInTheDocument();
    expect(within(results).queryByRole("heading", { name: /Robot Snake CAD Prototype/i })).not.toBeInTheDocument();
    expect(window.location.search).toContain("uses=product%3Aheygen%2Fhyperframes");
    await userEvent.click(screen.getByRole("button", { name: "Clear Product or Skill filter" }));
    expect(within(screen.getByRole("region", { name: "Result list" })).getByRole("heading", { name: /Robot Snake CAD Prototype/i })).toBeInTheDocument();
  });

  it("links the reconstructed Motion Designer result to its skill", () => {
    render(<DynamicOutcomeDetailPage outcomeFixture={{ ...detailFixture, slug: "possible-launch-film", recipe: { provenance: { method: "reconstructed" } } }} />);
    expect(screen.getByRole("heading", { name: "Made with the Motion Designer skill" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See the skill" })).toHaveAttribute("href", "/skills/motion-designer/");
  });

  it("marks our own results as ours, not Community, and puts the film caption under the player", () => {
    const { container } = render(<DynamicOutcomeDetailPage outcomeFixture={{ ...detailFixture, preview: { video: { src: "https://example.com/film.mp4", poster: "https://example.com/poster.jpg", caption: "The finished film." } } }} />);
    expect(container.querySelector(".outcome-meta")?.textContent).not.toMatch(/community/i);
    expect(screen.getByText("Made by Possible")).toBeInTheDocument();
    const caption = screen.getByText("The finished film.");
    expect(caption.closest("figure")).toBeNull();
    expect(caption.previousElementSibling?.tagName).toBe("FIGURE");
    cleanup();
    const outside = render(<DynamicOutcomeDetailPage outcomeFixture={{ ...detailFixture, author_name: "Theo" }} />);
    expect(outside.container.querySelector(".outcome-meta")?.textContent).toMatch(/community/);
  });

  it("shows a source-owned preview, exact prompt, provenance, and artifacts", async () => {
    const outcomeWithGallery = {
      ...detailFixture,
      requirements: ["Reference image", "Target dimensions", "Material choice", "Printer constraints"],
      preview: { images: [{ src: "https://example.com/tall-result.png", alt: "Tall result preview", cover: true }, { src: "https://example.com/detail.png", alt: "Detail preview" }] },
    } satisfies DirectoryOutcomeDetail;
    const { container } = render(<DynamicOutcomeDetailPage outcomeFixture={outcomeWithGallery} attributionsFixture={[{ id: "heygen/hyperframes", kind: "Product", name: "HyperFrames", owner: "HeyGen", href: "/?uses=product%3Aheygen%2Fhyperframes#discover", role: "primary" }]} />);
    expect(screen.getByRole("heading", { name: "Possible Launch Film", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Result" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Exact prompt" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Download the result" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy prompt" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show full prompt" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Tall result preview" })).toBeInTheDocument();
    expect(container.querySelector(".outcome-gallery-stage")).toBeInTheDocument();
    expect(container.querySelector(".outcome-downloads")).toBeInTheDocument();
    expect(screen.getByText("HyperFrames")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show image 2" }));
    expect(screen.getByRole("img", { name: "Detail preview" })).toBeInTheDocument();
    expect(screen.queryByText("Printer constraints")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show all 4 requirements" }));
    expect(screen.getByText("Printer constraints")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show full prompt" }));
    expect(container.querySelector(".outcome-prompt-panel")).toHaveClass("is-expanded");
    await userEvent.click(screen.getByRole("button", { name: "Remix prompt" }));
    expect(screen.getByRole("textbox", { name: "Remix prompt" })).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/workstreams|trust|verification framework/i);
    expect((await axe(container)).violations).toHaveLength(0);
  });

  it("shows the recipe after the result and copies the complete kit without losing prompt copy", async () => {
    const user = userEvent.setup();
    const commit = "a".repeat(40);
    const outcome: DirectoryOutcomeDetail = {
      ...detailFixture,
      models: [
        { provider: "OpenAI", model: "GPT-6", agent: "Codex", role: "execution" },
        { provider: "Anthropic", model: "Claude", agent: "Claude Code", role: "review" },
      ],
      recipe: {
        agent: { name: "Codex", version: "1.2", url: "https://example.com/agent" },
        skills: [{ repository: "maker/film", directory: "skills/video", lastReviewedCommit: commit }],
        references: [{ kind: "document", label: "Visual brief", url: "https://example.com/brief", purpose: "Sets the visual direction." }],
        tools: [{ name: "Renderer", purpose: "Renders the final film.", url: "https://example.com/render" }],
        steps: [{ title: "Storyboard", instructions: "Plan three scenes.", prompt: "Draft the opening scene." }, { title: "Render", instructions: "Render and inspect the result." }],
      },
    };
    const { container } = render(<DynamicOutcomeDetailPage outcomeFixture={outcome} />);
    const panel = screen.getByRole("region", { name: "How it was made" });
    expect(container.querySelector(".outcome-gallery")?.nextElementSibling).toHaveClass("outcome-hero");
    expect(within(panel).getByText("GPT-6 · OpenAI · execution · Codex")).toBeInTheDocument();
    expect(within(panel).getByText("Claude · Anthropic · review · Claude Code")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: /maker\/film/ })).toHaveAttribute("href", `https://github.com/maker/film/tree/${commit}/skills/video`);
    expect(within(panel).getByText("Sets the visual direction.")).toBeInTheDocument();
    expect(within(panel).getByText("Renders the final film.")).toBeInTheDocument();
    expect(Array.from(panel.querySelectorAll("ol h4")).map((element) => element.textContent)).toEqual(["Storyboard", "Render"]);
    for (const link of panel.querySelectorAll("a")) expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await user.click(heroActions().getByRole("button", { name: "Copy details" }));
    const kit = await navigator.clipboard.readText();
    expect(kit).toContain(commit);
    expect(kit).toContain("Claude · Anthropic · review · Claude Code");
    expect(kit).toContain("1. Storyboard\nPlan three scenes.\nStep prompt:\nDraft the opening scene.");
    expect(kit).toContain("2. Render\nRender and inspect the result.");
    expect(kit).toContain("Exact published prompt\nCreate a launch film.");
    await user.click(heroActions().getByRole("button", { name: "Copy prompt" }));
    expect(await navigator.clipboard.readText()).toBe(outcome.prompt);
    await user.click(screen.getByRole("button", { name: "Remix prompt" }));
    await user.clear(screen.getByRole("textbox", { name: "Remix prompt" }));
    await user.type(screen.getByRole("textbox", { name: "Remix prompt" }), "Make a shorter film.");
    await user.click(screen.getByRole("button", { name: "Copy remixed prompt" }));
    expect(await navigator.clipboard.readText()).toBe("Make a shorter film.");
    await user.click(within(panel).getByRole("button", { name: "Copy details" }));
    expect(await navigator.clipboard.readText()).toContain("Exact published prompt\nCreate a launch film.");
    expect((await axe(container)).violations).toHaveLength(0);
  });

  it("preserves emoji and script joiners in displayed and copied prompts", async () => {
    const user = userEvent.setup();
    const prompt = "Draw ❤️ and 👩‍💻 with the label می‌روم and क्‍ष.";
    render(<DynamicOutcomeDetailPage outcomeFixture={{ ...detailFixture, prompt }} />);
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(await navigator.clipboard.readText()).toBe(prompt);
  });

  it("makes invisible text visible in legacy prompts, recipe steps and clipboard content", async () => {
    const user = userEvent.setup();
    const hidden = String.fromCodePoint(0xe0041);
    const outcome: DirectoryOutcomeDetail = { ...detailFixture, prompt: `Draw a planet.${hidden}`, recipe: { steps: [{ title: "Draw", instructions: "Use circles.", prompt: `Add rings.${hidden}` }] } };
    const { container } = render(<DynamicOutcomeDetailPage outcomeFixture={outcome} />);
    expect(screen.getByRole("note")).toHaveTextContent("hidden characters");
    expect(container.textContent).not.toContain(hidden);
    await user.click(heroActions().getByRole("button", { name: "Copy prompt" }));
    expect(await navigator.clipboard.readText()).toBe("Draw a planet.\\u{e0041}");
    await user.click(heroActions().getByRole("button", { name: "Copy details" }));
    expect(await navigator.clipboard.readText()).toContain("Add rings.\\u{e0041}");
    expect(await navigator.clipboard.readText()).not.toContain(hidden);
  });

  it("distinguishes recorded and reconstructed recipes in the page and copied text", async () => {
    const user = userEvent.setup();
    const recorded: DirectoryOutcomeDetail = { ...detailFixture, recipe: {
      provenance: { method: "recorded", source: "claude-code", reviewedAt: "2026-09-30T00:00:00Z", reviewDigest: "a".repeat(64) },
      notes: ["Some source details were removed for privacy."],
      steps: [{ title: "First request", instructions: "Recorded user message", prompt: "Make a spinning planet." }],
    } };
    render(<DynamicOutcomeDetailPage outcomeFixture={recorded} />);
    expect(screen.getByText(/Recorded: a creator-reviewed session/)).toBeInTheDocument();
    await user.click(heroActions().getByRole("button", { name: "Copy details" }));
    expect(await navigator.clipboard.readText()).toContain("Some source details were removed for privacy.");
    expect(await navigator.clipboard.readText()).toContain("Recorded from session");
    cleanup();
    render(<DynamicOutcomeDetailPage outcomeFixture={{ ...detailFixture, recipe: { provenance: { method: "reconstructed" } } }} />);
    expect(screen.getByText("Reconstructed from the publisher's account.")).toBeInTheDocument();
    expect(screen.queryByText("Recorded from session")).not.toBeInTheDocument();
  });

  it("labels an external legacy Outcome prompt only while retaining its creator and model", async () => {
    const user = userEvent.setup();
    const outcome = { ...detailFixture, author_name: "Independent Maker", author_url: "https://maker.example", source_url: "https://github.com/maker/old-outcome", source_locator: "maker/old-outcome" };
    render(<DynamicOutcomeDetailPage outcomeFixture={outcome} />);
    const panel = screen.getByRole("region", { name: "How it was made" });
    expect(within(panel).getByText("No additional details were supplied.")).toBeInTheDocument();
    expect(within(panel).queryByText("PUBLISHED RECIPE")).not.toBeInTheDocument();
    expect(within(panel).getByText("GPT-5.6 · OpenAI · Codex")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Independent Maker" })).toHaveAttribute("href", "https://maker.example");
    await user.click(screen.getByRole("button", { name: "Copy details" }));
    expect(await navigator.clipboard.readText()).toContain("Prompt only — no recipe was published.");
    expect(await navigator.clipboard.readText()).toContain(outcome.prompt);
  });

  it("keeps partial recipe omissions explicit and rejects unsafe recipe links", () => {
    render(<DynamicOutcomeDetailPage outcomeFixture={{ ...detailFixture, model: null, provider: null, agent: null, recipe: { tools: [{ name: "Offline editor", purpose: "Edited the result.", url: "javascript:alert(1)" }] } }} />);
    const panel = screen.getByRole("region", { name: "How it was made" });
    expect(within(panel).getByText("Not recorded.")).toBeInTheDocument();
    expect(within(panel).getByText("No steps were recorded.")).toBeInTheDocument();
    expect(within(panel).getByText("Offline editor")).toBeInTheDocument();
    expect(within(panel).queryByRole("link")).not.toBeInTheDocument();
    expect(panel).toHaveTextContent("Reconstructed from the publisher");
  });

  it("makes Copy recipe the hero's primary action when a recipe exists, with Copy prompt secondary", async () => {
    const user = userEvent.setup();
    const outcome: DirectoryOutcomeDetail = { ...detailFixture, recipe: { steps: [{ title: "Storyboard", instructions: "Plan three scenes." }] } };
    const { container } = render(<DynamicOutcomeDetailPage outcomeFixture={outcome} />);
    const buttons = heroActions().getAllByRole("button");
    expect(buttons.map((button) => button.textContent?.replace(/[↗✓]/g, "").trim())).toEqual(["Copy details", "Copy prompt"]);
    expect(buttons[0]).not.toHaveClass("copy-button--secondary");
    expect(buttons[1]).toHaveClass("copy-button--secondary");
    expect(heroActions().getByRole("link", { name: "Remix" })).toHaveAttribute("href", "#exact-prompt");
    await user.click(buttons[0]!);
    const kit = await navigator.clipboard.readText();
    expect(kit).toMatch(/^Possible Launch Film\nSource: https:\/\/github\.com\/fraylabs\/possible-outcomes\n\nPublished recipe — How it was made/);
    expect(kit).toContain("1. Storyboard\nPlan three scenes.");
    expect(kit.endsWith("Exact published prompt\nCreate a launch film.")).toBe(true);
    await user.click(buttons[1]!);
    expect(await navigator.clipboard.readText()).toBe("Create a launch film.");
    expect((await axe(container)).violations).toHaveLength(0);
  });

  it("keeps Copy prompt as the only hero copy action for prompt-only Outcomes", async () => {
    const user = userEvent.setup();
    render(<DynamicOutcomeDetailPage outcomeFixture={detailFixture} />);
    expect(heroActions().getAllByRole("button").map((button) => button.textContent?.replace(/[↗✓]/g, "").trim())).toEqual(["Copy prompt"]);
    expect(heroActions().getByRole("button", { name: "Copy prompt" })).not.toHaveClass("copy-button--secondary");
    expect(heroActions().queryByRole("button", { name: "Copy details" })).not.toBeInTheDocument();
    await user.click(heroActions().getByRole("button", { name: "Copy prompt" }));
    expect(await navigator.clipboard.readText()).toBe(detailFixture.prompt);
  });

  it("records a use for hero copies of either the recipe or the prompt", async () => {
    const user = userEvent.setup();
    vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://directory.example");
    const uses: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/outcomes/use")) uses.push(JSON.parse(String(init?.body)).outcomeId);
      return new Response(JSON.stringify({ counted: true }));
    }));
    render(<DynamicOutcomeDetailPage outcomeFixture={{ ...detailFixture, recipe: { steps: [{ title: "Plan", instructions: "Plan it." }] } }} />);
    await user.click(heroActions().getByRole("button", { name: "Copy details" }));
    await user.click(heroActions().getByRole("button", { name: "Copy prompt" }));
    await vi.waitFor(() => expect(uses).toEqual([detailFixture.id, detailFixture.id]));
  });

  it("marks catalog cards as Recipe or Prompt only and copies the recipe when one exists", async () => {
    const user = userEvent.setup();
    const kit = "Possible Launch Film\n\nPublished recipe — How it was made\n\nExact published prompt\nCreate a launch film.";
    const outcomes = [{ ...seedOutcomes[0]!, recipe: kit }, seedOutcomes[1]!];
    const { container } = render(<OutcomesPage outcomesFixture={outcomes} />);
    const [withRecipe, promptOnly] = screen.getAllByRole("article");
    expect(within(withRecipe!).getByText("Result")).toHaveAttribute("data-kind", "recipe");
    expect(within(promptOnly!).getByText("Prompt")).toHaveAttribute("data-kind", "prompt");
    expect(within(withRecipe!).queryByRole("button", { name: /Copy prompt/ })).not.toBeInTheDocument();
    await user.click(within(withRecipe!).getByRole("button", { name: "Copy details for Possible Launch Film" }));
    expect(await navigator.clipboard.readText()).toBe(kit);
    await user.click(within(promptOnly!).getByRole("button", { name: "Copy prompt for Lantern Rain: Quiet Soundtrack" }));
    expect(await navigator.clipboard.readText()).toBe("Compose a quiet soundtrack.");
    expect((await axe(container)).violations).toHaveLength(0);
  });

  it("filters the catalog to Outcomes with recipes and keeps the filter in the URL", async () => {
    const user = userEvent.setup();
    const outcomes = [{ ...seedOutcomes[0]!, recipe: "kit" }, seedOutcomes[1]!, seedOutcomes[2]!];
    render(<OutcomesPage outcomesFixture={outcomes} />);
    const toggle = screen.getByRole("button", { name: "With details" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(window.location.search).toContain("recipe=1");
    expect(screen.getByRole("heading", { name: "Results with details", level: 2 })).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Possible Launch Film" })).toBeInTheDocument();
    await user.click(toggle);
    expect(window.location.search).not.toContain("recipe=1");
    expect(screen.getAllByRole("article")).toHaveLength(3);
    cleanup();
    window.history.pushState({}, "", "/?recipe=1");
    render(<OutcomesPage outcomesFixture={outcomes} />);
    expect(screen.getByRole("button", { name: "With details" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });

  it("hides the recipe filter when no Outcome has a recipe", () => {
    render(<OutcomesPage outcomesFixture={seedOutcomes} />);
    expect(screen.queryByRole("button", { name: "With details" })).not.toBeInTheDocument();
    expect(screen.getAllByText("Prompt")).toHaveLength(3);
  });

  it("builds the card recipe kit from directory rows that publish a recipe", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://directory.example");
    const row = { id: "row-1", slug: "film", title: "Film", summary: "A film.", prompt: "Make the film.", result_media_url: null, poster_url: null, provider: "OpenAI", model: "GPT-6", author_name: null, requirements: ["A brief"], published_at: "2026-10-01T00:00:00Z", publication_kind: "community", source_url: "https://github.com/maker/outcomes", primary_attribution: null, secondary_attributions: [], use_count: 0, like_count: 0, models: [{ provider: "OpenAI", model: "GPT-6", role: "execution" }], inputs: [] };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ outcomes: [{ ...row, recipe: { steps: [{ title: "Cut", instructions: "Cut the film." }] } }, { ...row, id: "row-2", recipe: null }] }))));
    const [withRecipe, promptOnly] = await fetchDiscoveryOutcomes();
    expect(withRecipe?.recipe).toBe("Film\nSource: https://github.com/maker/outcomes\n\nPublished recipe — How it was made\nOnly recorded details are included; unlisted ingredients and steps are unknown.\nModel: GPT-6 · OpenAI · execution\n\nRequirements\n- A brief\n\nOrdered steps\n1. Cut\nCut the film.\n\nExact published prompt\nMake the film.");
    expect(promptOnly?.recipe).toBeUndefined();
  });

  it("documents the same small public contract", () => {
    render(<DocsPage />);
    expect(screen.getByRole("heading", { name: "Results and the details behind them" })).toBeInTheDocument();
    cleanup();
    render(<AuthoringDocsPage />);
    expect(screen.getByRole("heading", { name: "Publish from your source" })).toBeInTheDocument();
    expect(screen.getByText(/Possible reads it—no account required/i)).toBeInTheDocument();
  });

  it("publishes from a public source without a publisher account", () => {
    render(<PublishPage />);
    expect(screen.getByRole("heading", { name: "Publish from your source." })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /GitHub repository or publisher domain/i })).toBeInTheDocument();
  });

  it("normalizes publisher sources without inventing account state", () => {
    expect(normalizeSource(" https://example.com/ ")).toBe("https://example.com");
    expect(normalizeSource("owner/repository")).toBe("owner/repository");
  });

  it("sells each agent as a US$19 download through its payment link", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ outcomes: [] }))));
    render(<AgentProfilePage agent={findAgentProfile("competitor-analyst")!} />);
    expect(screen.getByRole("heading", { name: "Competitor Analyst" })).toBeInTheDocument();
    expect(screen.getByText("US$19")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Buy the Competitor Analyst skill" })).toHaveAttribute("href", paymentLinks["competitor-analyst"]);
    expect(document.querySelector(".buy-box .buy-terms")?.textContent).toBe("By buying, you agree to our Terms and Refund Policy. Your purchase is sold through Link, a Stripe company, which takes your payment.");
    expect(screen.getByText("Claude Code, Codex")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Portfolio" })).toBeInTheDocument();
    const buyLegal = document.querySelector(".buy-box .buy-legal")!;
    expect([...buyLegal.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/terms/", "/refunds/", "/privacy/"]);
    expect(document.body.textContent).not.toMatch(/hire|hiring|cleanroom|waitlist/i);
  });

  it("says an agent with no portfolio has no published results yet", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ outcomes: [] }))));
    render(<AgentProfilePage agent={findAgentProfile("customer-profiler")!} />);
    expect(screen.getByRole("heading", { name: "Portfolio" })).toBeInTheDocument();
    expect(screen.getByText("No published results yet.")).toBeInTheDocument();
    expect(document.querySelector(".agent-portfolio")).toBeNull();
  });

  it("lists the Animated Shorts Maker with its credit and the nine-agent bundle", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ outcomes: [] }))));
    render(<AgentProfilePage agent={findAgentProfile("animated-shorts-maker")!} />);
    expect(screen.getByRole("heading", { name: "Animated Shorts Maker" })).toBeInTheDocument();
    expect(screen.getByText("Workflow inspired by mromidev/claude-animated-shorts (MIT)." )).toBeInTheDocument();
    expect(screen.getByText("US$19")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Buy the Animated Shorts Maker skill" })).toHaveAttribute("href", paymentLinks["animated-shorts-maker"]);
    cleanup();
    render(<AgentsPage />);
    expect(screen.getByText("Every skill on sale, US$49")).toBeInTheDocument();
    expect(screen.getByText("Every skill on sale, US$49")).toBeInTheDocument();
  });

  it("keeps one payment link key per agent, the bundle and each paid recipe", () => {
    expect(Object.keys(paymentLinks).sort()).toEqual([...agentProfiles.map((agent) => agent.slug), BUNDLE_SLUG, ...Object.keys(paidRecipes)].sort());
  });

  it("turns Buy into the agent's payment link once it is set", async () => {
    vi.resetModules();
    vi.doMock("./payment-links.json", () => ({ default: { "competitor-analyst": "https://example.com/pay/competitor-analyst" } }));
    try {
      const { BuyBox } = await import("./buy");
      render(<BuyBox slug="competitor-analyst" priceUsd={19} label="Buy this agent" what="for this agent." />);
      expect(screen.getByRole("link", { name: "Buy this agent" })).toHaveAttribute("href", "https://example.com/pay/competitor-analyst");
      expect(screen.queryByRole("button", { name: "Opening soon" })).toBeNull();
    } finally {
      vi.doUnmock("./payment-links.json");
      vi.resetModules();
    }
  });

  it("keeps Buy off, with no purchase terms, while a payment link is empty", async () => {
    vi.resetModules();
    vi.doMock("./payment-links.json", () => ({ default: { "competitor-analyst": "" } }));
    try {
      const { BuyBox } = await import("./buy");
      render(<BuyBox slug="competitor-analyst" priceUsd={19} label="Buy this agent" what="for this agent." />);
      expect(screen.getByRole("button", { name: "Opening soon" })).toBeDisabled();
      expect(screen.queryByRole("link", { name: "Buy this agent" })).toBeNull();
      expect(document.querySelector(".buy-box .buy-terms")).toBeNull();
      expect([...document.querySelectorAll(".buy-box .buy-legal a")].map((link) => link.getAttribute("href"))).toEqual(["/terms/", "/refunds/", "/privacy/"]);
    } finally {
      vi.doUnmock("./payment-links.json");
      vi.resetModules();
    }
  });

  it("offers all agents as a US$49 bundle on the index", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ outcomes: [] }))));
    render(<AgentsPage />);
    expect(screen.getByText("Every skill on sale, US$49")).toBeInTheDocument();
    const buyLegal = document.querySelector(".buy-box .buy-legal")!;
    expect([...buyLegal.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/terms/", "/refunds/", "/privacy/"]);
    expect(screen.getByRole("link", { name: "Buy every skill on sale" })).toHaveAttribute("href", paymentLinks[BUNDLE_SLUG]);
    expect(document.body.textContent).not.toMatch(/hire|hiring|cleanroom|waitlist/i);
  });
});
