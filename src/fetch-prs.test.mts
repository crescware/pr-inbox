import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { fetchPRs } from "./fetch-prs.mts";
import { pr, review, target } from "./fixtures.mts";
import { gh } from "./gh.mts";
import type { PR } from "./types.mts";

vi.mock("./gh.mts", () => ({ gh: vi.fn() }));
vi.mock("./sleep.mts", () => ({ sleep: vi.fn() }));

/** gh pr list と gh api graphql の応答を prs から作る */
const respond = (
  prs: PR[],
  graphql?: (args: string[]) => unknown,
  reviewed: { number: number }[] = [],
) => {
  vi.mocked(gh).mockImplementation((args: string[]) => {
    if (args[0] === "pr") {
      if (args.includes("--search")) {
        return reviewed;
      }
      const list = prs.map((p) => ({ ...p, detail: undefined }));
      return JSON.parse(JSON.stringify(list));
    }
    if (graphql) {
      return graphql(args);
    }
    const details = Object.fromEntries(prs.map((p) => ["p" + p.number, p.detail]));
    return { data: { repository: details } };
  });
};
const progress = () => vi.mocked(console.error).mock.calls.map(([message]) => message);

beforeEach(() => {
  vi.mocked(gh).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

test("対象リポジトリの Open PR を取得し、詳細を 5 件ずつ取得する", () => {
  const prs = Array.from({ length: 6 }, (_, i) => pr(i + 1, "main", "feature-" + (i + 1)));
  respond(prs);
  const result = fetchPRs(target, "author");
  expect(vi.mocked(gh).mock.calls[0]?.[0].slice(0, 4)).toEqual([
    "pr",
    "list",
    "--repo",
    "org/repo",
  ]);
  expect(vi.mocked(gh).mock.calls[0]?.[0]).toContain(
    "number,title,isDraft,additions,deletions,author,baseRefName,headRefName,isCrossRepository,reviewRequests",
  );
  expect(gh).toHaveBeenCalledTimes(4);
  expect(progress()).toEqual([
    "Fetching open PRs...",
    "Fetching details: #1, #2, #3, #4, #5",
    "Fetching details: #6",
  ]);
  expect(result.prs.map((p) => p.number)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(result.warnings).toEqual([]);
});
test("指定した作者の PR と、その親の PR だけ詳細を取得する", () => {
  const parent = pr(1, "main", "parent");
  parent.author.login = "another-author";
  const other = pr(2, "main", "other");
  other.author.login = "another-author";
  respond([parent, other, pr(3, "parent", "child")]);
  fetchPRs(target, "author");
  expect(progress()).toContain("Fetching details: #1, #3");
});
test("GitHub CLI の app/ 形式の作者名を [bot] 形式に揃えて対象 PR の詳細を取得する", () => {
  const bot = pr();
  bot.author.login = "app/dependency-helper";
  respond([bot, pr(2, "main", "other")]);
  const result = fetchPRs(target, "Dependency-Helper[bot]");
  expect(progress()).toContain("Fetching details: #1");
  expect(result.prs[0]?.author.login).toBe("dependency-helper[bot]");
  expect(result.prs[0]?.detail).toBeDefined();
  expect(result.prs[1]?.detail).toBeUndefined();
});
test("レビュー依頼中・レビュー済みの PR と親の詳細を取得し、無関係な PR は取得しない", () => {
  const parent = pr(8, "main", "parent");
  const requested = pr(2, "parent", "requested");
  requested.reviewRequests = [{ login: "Selected-User" }];
  const reviewed = pr(3, "main", "reviewed");
  reviewed.detail.reviews.nodes = [review("APPROVED", "", undefined, "selected-user")];
  respond([pr(4, "main", "unrelated"), requested, reviewed, parent], undefined, [{ number: 3 }]);
  const result = fetchPRs(target, "selected-user");
  expect(progress()).toEqual(["Fetching open PRs...", "Fetching details: #3, #8, #2"]);
  expect(result.prs.filter((p) => p.detail).map((p) => p.number)).toEqual([2, 3, 8]);
  expect(vi.mocked(gh).mock.calls[1]?.[0]).toEqual([
    "pr",
    "list",
    "--repo",
    "org/repo",
    "--state",
    "open",
    "--limit",
    "500",
    "--search",
    "reviewed-by:selected-user",
    "--json",
    "number",
  ]);
  expect(result.warnings).toEqual([]);
});
test("取得範囲のレビュー履歴に指定ユーザーがいなくても、検索で見つかった PR を含める", () => {
  const reviewed = pr(1);
  reviewed.detail.reviews.nodes = Array.from({ length: 100 }, () => review("COMMENTED"));
  reviewed.detail.reviews.pageInfo.hasPreviousPage = true;
  respond([reviewed], undefined, [{ number: 1 }]);
  const result = fetchPRs(target, "selected-user");
  expect(result.prs[0]?.detail).toBeDefined();
  expect(result.prs[0]?.reviewedBy).toBe("selected-user");
});
test("レビュー詳細の取得に失敗しても、検索で確認したレビュアー情報を残す", () => {
  respond(
    [pr()],
    () => {
      throw new Error("timeout");
    },
    [{ number: 1 }],
  );
  const result = fetchPRs(target, "selected-user");
  expect(progress()).toContain("Fetching details: #1");
  expect(result.prs[0]).toMatchObject({ number: 1, reviewedBy: "selected-user" });
  expect(result.prs[0]?.detail).toBeUndefined();
  expect(result.warnings).toEqual(["Failed to fetch #1: timeout"]);
});
test("レビュー済み PR の検索に失敗したら、対象を欠いた一覧を返さずエラーにする", () => {
  respond([pr()]);
  const mock = vi.mocked(gh).getMockImplementation()!;
  vi.mocked(gh).mockImplementation((args: string[]) => {
    if (args.includes("--search")) {
      throw new Error("search unavailable");
    }
    return mock(args);
  });
  expect(() => fetchPRs(target, "selected-user")).toThrow("search unavailable");
});
test("最新コミットの check runs と commit statuses をまとめて取得する", () => {
  const p = pr();
  p.detail.headCommit = {
    nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }],
  };
  respond([p]);
  const result = fetchPRs(target, "author");
  const query = vi.mocked(gh).mock.calls[2]?.[0].find((arg) => arg.startsWith("query="));
  expect(query).toContain("headCommit:commits(last:1){nodes{commit{statusCheckRollup{state}}}}");
  expect(result.prs[0]?.detail).toMatchObject({
    headCommit: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  });
});
test("リポジトリ名はクエリに埋め込まず GraphQL の変数で渡す", () => {
  respond([pr()]);
  fetchPRs({ repo: "other/repo", trunk: "main" }, "author");
  const graphql = vi.mocked(gh).mock.calls[2]?.[0] ?? [];
  expect(graphql.slice(0, 6)).toEqual(["api", "graphql", "-f", "owner=other", "-f", "name=repo"]);
  expect(graphql.find((arg) => arg.startsWith("query="))).not.toContain("other");
});
test("詳細のブランチ名で一覧の値を置き換え、Open でなくなった PR は除く", () => {
  const renamed = pr(1, "main", "feature");
  renamed.detail.headRefName = "renamed";
  const merged = pr(2, "main", "merged");
  merged.detail.state = "MERGED";
  respond([renamed, merged]);
  const result = fetchPRs(target, "author");
  expect(result.prs.map((p) => [p.number, p.headRefName])).toEqual([[1, "renamed"]]);
});
test("詳細を取得できなかった PR は警告にし、詳細なしで残す", () => {
  respond([pr(1), pr(2, "main", "second")], () => {
    throw new Error("timeout");
  });
  const result = fetchPRs(target, "author");
  expect(result.warnings).toEqual(["Failed to fetch #1, #2: timeout"]);
  expect(result.prs.map((p) => p.detail)).toEqual([undefined, undefined]);
});
test("応答に詳細が欠けていれば警告にする", () => {
  const first = pr(1);
  respond([first, pr(2, "main", "second")], () => ({
    data: { repository: { p1: first.detail } },
  }));
  const result = fetchPRs(target, "author");
  expect(result.warnings).toEqual(["Failed to fetch #1, #2: Missing details for #2"]);
});
test("Open PR が 500 件以上あると merge 順を決められないのでエラーにする", () => {
  respond(Array.from({ length: 500 }, (_, i) => pr(i + 1)));
  expect(() => fetchPRs(target, "author")).toThrow(
    "Cannot determine merge order with 500 or more open PRs",
  );
});
test("コンフリクトの判定が計算中の PR は、問い合わせ直した結果を使う", () => {
  const p = pr(1);
  p.detail.mergeable = "UNKNOWN";
  respond([p], (args) =>
    args.some((arg) => arg.includes("){mergeable}"))
      ? { data: { repository: { p1: { mergeable: "CONFLICTING" } } } }
      : { data: { repository: { p1: p.detail } } },
  );
  const result = fetchPRs(target, "author");
  expect(result.prs[0]?.detail?.mergeable).toBe("CONFLICTING");
  expect(result.warnings).toEqual([]);
});
