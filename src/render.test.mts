import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { Temporal } from "temporal-polyfill-lite";
import { describe, expect, test } from "vitest";

import { inTerminal, pr, review, target, withStdoutTTY } from "./fixtures.mts";
import { render } from "./render.mts";
import type { PR } from "./types.mts";
import { width } from "./width.mts";

const withoutColors = (output: string): string =>
  // eslint-disable-next-line no-control-regex -- Remove SGR colors while retaining OSC 8 links.
  output.replaceAll(/\u001B\[[\d;]*m/g, "");

const section = (output: string, name: "Authored" | "Reviewing"): string =>
  output.split("\n" + name + "\n")[1]?.split(/\n(?:Authored|Reviewing|Abbreviations)\n/)[0] ?? "";
const tablePRs = (output: string): string[] =>
  output.split("\n").flatMap((line) => line.match(/^[✓✗? ] (#\d+\*?)/)?.[1] ?? []);
const treePRs = (output: string): string[] =>
  output.split("\n").flatMap((line) => line.match(/[├└]─ (#\d+\*?) /)?.[1] ?? []);

const tableHeader = (output: string): string =>
  output.split("\n").find((line) => /^  PR\s/.test(line)) ?? "";
const tableRows = (output: string): string[] =>
  output.split("\n").filter((line) => /^[✓✗? ] #\d+\*?\s/.test(line));

describe("出力の先頭", () => {
  test.each([
    { label: "PRあり", prs: [pr()] },
    { label: "PRなし", prs: [] },
    { label: "対象外のPRのみ", prs: [{ ...pr(), author: { login: "contributor" } }] },
  ])("$label でも対象行の前に空行、直後にISO UTCの実行時刻を表示する", ({ prs }) => {
    const now = Temporal.Instant.from("2026-02-03T13:05:06.123456789+09:00");
    const output = render(prs, "author", target, [], now, "Asia/Tokyo");
    expect(output.split("\n").slice(0, 4)).toEqual([
      "",
      "org/repo / author",
      "2026-02-03T04:05:06.123456789Z",
      "",
    ]);
  });
});

describe("作成PRとレビュー対象の分類", () => {
  const renderGroups = (): string => {
    const ownParent = pr(4, "main", "own-parent");
    ownParent.author.login = "Author";
    const ownChild = pr(2, "own-parent", "own-child");
    const reviewParent = pr(7, "main", "review-parent");
    reviewParent.author.login = "contributor";
    const requested = pr(3, "review-parent", "requested");
    requested.author.login = "contributor";
    requested.reviewRequests = [{ login: "AUTHOR" }];
    const reviewed = {
      ...pr(5, "main", "reviewed"),
      author: { login: "contributor" },
      reviewedBy: "Author",
      detail: undefined,
    };
    const unrelated = pr(99, "main", "unrelated");
    unrelated.author.login = "contributor";
    return render(
      [requested, ownChild, reviewed, reviewParent, ownParent, unrelated],
      "author",
      target,
    );
  };
  const commonColumns = [
    "PR",
    "Title",
    "Diff",
    "main",
    "Conflict",
    "Approved",
    "Fixed",
    "Commit",
    "Comment",
  ];
  describe.each([
    { name: "Authored", numbers: ["#4", "#2"], tail: ["Reviewer"] },
    { name: "Reviewing", numbers: ["#5*", "#7*", "#3*"], tail: ["Author", "Reviewer"] },
  ] as const)("$name", ({ name, numbers, tail }) => {
    test("対象PRを親から子の順にツリー表示する", () => {
      expect(treePRs(section(renderGroups(), name))).toEqual(numbers);
    });
    test("表もツリーと同じ順序にする", () => {
      expect(tablePRs(section(renderGroups(), name))).toEqual(numbers);
    });
    test("指定されたカラム順で表示する", () => {
      expect(tableHeader(section(renderGroups(), name)).trim().split(/\s+/)).toEqual([
        ...commonColumns,
        ...tail,
      ]);
    });
  });
  test("ツリーと表を各組に1つずつ表示する", () => {
    const output = renderGroups();
    expect(output.match(/\nStack\n/g)).toHaveLength(2);
    expect(output.match(/\nPRs\n/g)).toHaveLength(2);
  });
  test("無関係なPRを表示しない", () => {
    expect(renderGroups()).not.toContain("#99");
  });
});

describe.each(["Authored", "Reviewing"] as const)("2表の列揃え（最長タイトル: %s）", (longest) => {
  const layout = () => {
    const own = pr(12, "main", "own");
    own.reviewRequests = [{ login: "reviewer-a" }];
    const requested = pr(12345678, "main", "requested");
    requested.author.login = "contributor";
    requested.reviewRequests = [{ login: "author" }];
    const [long, short] = longest === "Authored" ? [own, requested] : [requested, own];
    long.title = "長".repeat(16);
    long.additions = 123456;
    long.deletions = 2;
    short.title = "Fix";
    short.additions = 7;
    short.deletions = 76543;
    const unrelated = pr(9999999999, "main", "unrelated");
    unrelated.author.login = "contributor";
    unrelated.title = "Outside selection ".repeat(20);
    unrelated.additions = 1234567890;
    unrelated.deletions = 1234567890;
    const prs = [unrelated, requested, own];
    const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
    const output = withStdoutTTY(false, () => render(prs, "author", target, [], now, "UTC"));
    return { prs, output };
  };
  test("2つの表に対象PRを1件ずつ表示する", () => {
    const { output } = layout();
    expect(output.split("\n").filter((line) => /^  PR\s/.test(line))).toHaveLength(2);
    expect(tableRows(output)).toHaveLength(2);
  });
  describe.each([
    { name: "Authored", reviewer: "reviewer-a", reviewerColumn: 105 },
    { name: "Reviewing", reviewer: "author", reviewerColumn: 112 },
  ] as const)("$name", ({ name, reviewer, reviewerColumn }) => {
    test("Commentまでの見出しを共通の列位置に揃える", () => {
      const header = tableHeader(section(layout().output, name));
      expect(
        ["PR", "Title", "Diff", "main", "Conflict", "Approved", "Fixed", "Commit", "Comment"].map(
          (label) => header.indexOf(label),
        ),
      ).toEqual([2, 13, 46, 61, 66, 75, 84, 90, 97]);
    });
    test("タイトルの開始位置を揃える", () => {
      const row = tableRows(section(layout().output, name))[0] ?? "";
      const title = name === longest ? "長".repeat(16) : "Fix";
      expect(width(row.slice(0, row.indexOf(title)))).toBe(13);
    });
    test("追加・削除行数をそれぞれ共通の右端に揃える", () => {
      const row = tableRows(section(layout().output, name))[0] ?? "";
      const changes = row.match(/\+\d+|-\d+/g) ?? [];
      expect(
        changes.map((value) => width(row.slice(0, row.indexOf(value) + value.length))),
      ).toEqual([53, 60]);
    });
    test("Reviewerをその表のカラム位置に表示する", () => {
      const row = tableRows(section(layout().output, name))[0] ?? "";
      expect(width(row.slice(0, row.lastIndexOf(reviewer)))).toBe(reviewerColumn);
    });
  });
  test("表示対象外のPRを含めない", () => {
    expect(layout().output).not.toContain("Outside selection");
  });
  test("色・リンク付きの端末出力でも可視文字を変えない", () => {
    const { prs, output } = layout();
    const terminal = inTerminal(
      new URL("./render.mts", import.meta.url),
      `m.render(${JSON.stringify(prs)}, "author", ${JSON.stringify(target)}, [], (await import("temporal-polyfill-lite")).Temporal.Instant.from("2026-10-09T12:00:00Z"), "UTC")`,
    );
    expect(stripVTControlCharacters(terminal)).toBe(output);
  });
});

describe.each(["Authored", "Reviewing"] as const)("%sのタイトルの表示幅制限", (name) => {
  test.each([
    { label: "全角30文字", title: "界".repeat(30), expected: "界".repeat(30), size: 60 },
    { label: "全角31文字", title: "界".repeat(31), expected: "界".repeat(28) + "...", size: 59 },
    { label: "ASCII60文字", title: "a".repeat(60), expected: "a".repeat(60), size: 60 },
    { label: "ASCII61文字", title: "a".repeat(61), expected: "a".repeat(57) + "...", size: 60 },
    {
      label: "日英混在",
      title: "a".repeat(55) + "界界界",
      expected: "a".repeat(55) + "界...",
      size: 60,
    },
    {
      label: "結合文字",
      title: "a".repeat(56) + "ézzzz",
      expected: "a".repeat(56) + "é...",
      size: 60,
    },
    {
      label: "結合濁点",
      title: "が".repeat(31),
      expected: "が".repeat(28) + "...",
      size: 59,
    },
    ...["👩‍💻", "👨‍👩‍👧‍👦", "👍🏽", "🇯🇵", "1️⃣"].map((emoji) => ({
      label: emoji,
      title: "a".repeat(55) + emoji.repeat(3),
      expected: "a".repeat(55) + emoji + "...",
      size: 60,
    })),
    {
      label: "絵文字を分断せずに切り詰める境界",
      title: "a".repeat(56) + "👩‍💻".repeat(3),
      expected: "a".repeat(56) + "...",
      size: 59,
    },
    { label: "短い複合絵文字", title: "👩‍💻", expected: "👩‍💻", size: 5 },
  ])("$label: ツリーは全文、表だけ省略し、その表示幅で列を揃える", ({ title, expected, size }) => {
    const p = pr(12);
    p.title = title;
    if (name === "Reviewing") {
      p.author.login = "contributor";
      p.reviewRequests = [{ login: "author" }];
    }
    const output = withStdoutTTY(false, () => render([p], "author", target));
    const [tree = ""] = section(output, name).split("\nPRs\n");
    const header = tableHeader(output);
    const row = tableRows(output)[0] ?? "";
    expect(tree).toContain("└─ #12" + (name === "Reviewing" ? "*" : "") + " " + title);
    expect(row.slice(header.indexOf("Title"), row.indexOf(" +123")).trimEnd()).toBe(expected);
    expect(header.indexOf("Diff")).toBe(10 + size + 1);
    expect(width(row.slice(0, row.indexOf("+123")))).toBe(10 + size + 1);
  });
});

describe.each(["Authored", "Reviewing"] as const)(
  "省略後のタイトルの共通幅（最長: %s）",
  (longest) => {
    const layout = () => {
      const own = pr(1, "main", "own");
      const requested = pr(2, "main", "requested");
      requested.author.login = "contributor";
      requested.reviewRequests = [{ login: "author" }];
      const [long, short] = longest === "Authored" ? [own, requested] : [requested, own];
      long.title = "a".repeat(55) + "👩‍💻".repeat(3);
      short.title = "界".repeat(31);
      const unrelated = pr(3, "main", "unrelated");
      unrelated.author.login = "contributor";
      unrelated.title = "z".repeat(500);
      const prs = [own, requested, unrelated];
      const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
      const output = withStdoutTTY(false, () => render(prs, "author", target, [], now, "UTC"));
      return { prs, output };
    };
    test("両方の表で省略後のタイトルに合わせて後続列を揃える", () => {
      const { output } = layout();
      for (const name of ["Authored", "Reviewing"] as const) {
        const text = section(output, name);
        const header = tableHeader(text);
        const row = tableRows(text)[0] ?? "";
        expect(header.indexOf("Diff")).toBe(71);
        expect(width(row.slice(0, row.indexOf("+123")))).toBe(71);
        expect(row).toContain(
          name === longest ? "a".repeat(55) + "👩‍💻..." : "界".repeat(28) + "...",
        );
      }
      expect(output).not.toContain("#3");
    });
    test("色とリンクを付けても表の省略・ツリーの全文・可視文字の位置を維持する", () => {
      const { prs, output } = layout();
      const terminal = inTerminal(
        new URL("./render.mts", import.meta.url),
        `m.render(${JSON.stringify(prs)}, "author", ${JSON.stringify(target)}, [], (await import("temporal-polyfill-lite")).Temporal.Instant.from("2026-10-09T12:00:00Z"), "UTC")`,
      );
      expect(stripVTControlCharacters(terminal)).toBe(output);
      const label = "a".repeat(55) + "👩‍💻...";
      const number = longest === "Authored" ? 1 : 2;
      expect(withoutColors(terminal)).toContain(
        "\u001B]8;;https://github.com/org/repo/pull/" +
          number +
          "\u001B\\" +
          label +
          "\u001B]8;;\u001B\\",
      );
    });
  },
);

describe("ReviewingのAuthor", () => {
  const renderAuthor = (login: string, isTTY = false): string => {
    const p = pr();
    p.author.login = login;
    p.reviewRequests = [{ login: "author" }];
    const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
    return withStdoutTTY(isTTY, () => render([p], "author", target, [], now, "UTC"));
  };
  describe.each([
    { login: "writer-long", short: "write" },
    { login: "Bo", short: "Bo" },
    { login: "abcde", short: "abcde" },
  ])("$login", ({ login, short }) => {
    test("作者名を先頭5文字までで表示する", () => {
      const row = tableRows(section(renderAuthor(login), "Reviewing"))[0] ?? "";
      expect(row.slice(row.indexOf(short), row.lastIndexOf("author")).trim()).toBe(short);
    });
    test("AuthorとReviewerを見出しの列位置に揃える", () => {
      const reviewing = section(renderAuthor(login), "Reviewing");
      const header = tableHeader(reviewing);
      const row = tableRows(reviewing)[0] ?? "";
      expect(width(row.slice(0, row.indexOf(short)))).toBe(header.indexOf("Author"));
      expect(width(row.slice(0, row.lastIndexOf("author")))).toBe(header.indexOf("Reviewer"));
    });
    test("1人のReviewerはフルネームで表示する", () => {
      const row = tableRows(section(renderAuthor(login), "Reviewing"))[0] ?? "";
      expect(row.slice(row.lastIndexOf("author"))).toBe("author");
    });
    test("端末では略称から元のGitHubアカウントへリンクする", () => {
      const terminal = renderAuthor(login, true);
      const row = terminal
        .split("\n")
        .find((line) => /^[✓✗? ] #1\*\s/.test(stripVTControlCharacters(line)));
      expect(row).toContain(
        "\u001B]8;;https://github.com/" + login + "\u001B\\" + short + "\u001B]8;;\u001B\\",
      );
      expect(stripVTControlCharacters(terminal)).toBe(renderAuthor(login));
    });
    test("パイプ出力には制御文字を付けない", () => {
      expect(renderAuthor(login)).not.toContain("\u001B");
    });
  });
  test("省略した作者はAbbreviationsに載せる", () => {
    const output = renderAuthor("writer-long");
    expect(section(output, "Reviewing")).not.toContain("writer-long");
    expect(output).toContain("\nAbbreviations\n\nwrite  writer-long\n");
  });
  test.each(["Bo", "abcde"])("省略していない作者 %s の対応表は出さない", (login) => {
    expect(renderAuthor(login)).not.toContain("\nAbbreviations\n");
  });
});

describe("両方の組に必要な親PR", () => {
  const renderParents = (): string => {
    const parent = pr(10, "main", "parent");
    parent.author.login = "contributor";
    parent.reviewRequests = [{ login: "author" }];
    const own = pr(12, "parent", "own");
    own.reviewRequests = [{ login: "author" }];
    const requested = pr(14, "own", "requested");
    requested.author.login = "contributor";
    requested.reviewRequests = [{ login: "author" }];
    const unrelated = pr(15, "own", "unrelated");
    unrelated.author.login = "contributor";
    return render([requested, own, unrelated, parent], "author", target);
  };
  describe.each([
    { name: "Authored", numbers: ["#10*", "#12"] },
    { name: "Reviewing", numbers: ["#10*", "#12", "#14*"] },
  ] as const)("$name", ({ name, numbers }) => {
    test("必要な親PRをツリーに含める", () => {
      expect(treePRs(section(renderParents(), name))).toEqual(numbers);
    });
    test("必要な親PRを表にも含める", () => {
      expect(tablePRs(section(renderParents(), name))).toEqual(numbers);
    });
  });
  test("Reviewingの親PRにも実際の作者を表示する", () => {
    const rows = tableRows(section(renderParents(), "Reviewing"));
    expect(rows.map((line) => line.trim().split(/\s+/).slice(-2))).toEqual([
      ["contr", "author"],
      ["autho", "author"],
      ["contr", "author"],
    ]);
  });
  test("Reviewingでも親子の階層を維持する", () => {
    expect(section(renderParents(), "Reviewing")).toContain(
      "└─ #10* テスト\n   └─ #12 テスト\n      └─ #14* テスト",
    );
  });
  test("他の作者を示す凡例は全体で1つにする", () => {
    expect(renderParents().match(/\* PR by another author/g)).toHaveLength(1);
  });
  test("無関係な子PRを追加しない", () => {
    expect(renderParents()).not.toContain("#15");
  });
});

describe("AuthorとReviewer共通のAbbreviations", () => {
  const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
  const fixture = () => {
    const own = pr(1, "main", "own");
    own.reviewRequests = [{ login: "review-alpha" }, { login: "helper-one" }];
    const requested = pr(2, "main", "requested");
    requested.author.login = "review-author";
    requested.reviewRequests = [{ login: "author" }, { login: "review-beta" }];
    const prs = [requested, own];
    return { prs, output: render(prs, "author", target, ["Example warning"], now, "UTC") };
  };
  test.each([
    { name: "Authored", numbers: ["#1"] },
    { name: "Reviewing", numbers: ["#2*"] },
  ] as const)("$nameの表を表示する", ({ name, numbers }) => {
    expect(tablePRs(section(fixture().output, name))).toEqual(numbers);
  });
  test("見出しをAbbreviationsにして全体で1つにまとめる", () => {
    const { output } = fixture();
    expect(output.match(/\nAbbreviations\n/g)).toHaveLength(1);
    expect(output).not.toContain("\nReviewers\n");
  });
  test("略称が同じ作者とレビュアーを同じ項目に載せる", () => {
    const lookup = fixture().output.split("\nAbbreviations\n\n")[1]?.split("\nWarning: ")[0];
    expect(lookup).toBe(
      [
        "autho  author",
        "helpe  helper-one",
        "revie  review-alpha, review-author, review-beta",
        "",
      ].join("\n"),
    );
  });
  test("略記一覧を両方の表の後に配置する", () => {
    const { output } = fixture();
    expect(output.indexOf("\nAbbreviations\n")).toBeGreaterThan(output.indexOf("  #2* "));
  });
  test("警告を略記一覧の後に表示する", () => {
    expect(fixture().output).toMatch(/\n\nWarning: Example warning$/);
  });
  test("端末の色とリンクで可視文字を変えない", () => {
    const { prs, output } = fixture();
    const terminal = inTerminal(
      new URL("./render.mts", import.meta.url),
      `m.render(${JSON.stringify(prs)}, "author", ${JSON.stringify(target)}, ["Example warning"], (await import("temporal-polyfill-lite")).Temporal.Instant.from("2026-10-09T12:00:00Z"), "UTC")`,
    );
    expect(stripVTControlCharacters(terminal)).toBe(output);
  });
  test("自分のReviewer略称を既存の緑色で強調する", () => {
    const { prs } = fixture();
    const terminal = inTerminal(
      new URL("./render.mts", import.meta.url),
      `m.render(${JSON.stringify(prs)}, "author", ${JSON.stringify(target)}, ["Example warning"])`,
    );
    expect(terminal).toContain(
      "\u001B[32m\u001B]8;;https://github.com/author\u001B\\autho\u001B]8;;\u001B\\\u001B[39m",
    );
  });
});
test.each(["Authored", "Reviewing"] as const)(
  "%s だけの場合は対象のない組の表を増やさない",
  (name) => {
    const p = pr();
    if (name === "Reviewing") {
      p.author.login = "contributor";
      p.reviewRequests = [{ login: "author" }];
    }
    const output = render([p], "author", target);
    expect(output).toContain("\n" + name + "\n");
    expect(output).not.toContain("\n" + (name === "Authored" ? "Reviewing" : "Authored") + "\n");
    expect(output.match(/\nStack\n/g)).toHaveLength(1);
    expect(output.match(/\nPRs\n/g)).toHaveLength(1);
    expect(output).not.toContain("No matching open PRs.");
  },
);
test("デフォルトが develop でも main・hotfix 宛の PR と stack を両方の組に表示する", () => {
  const ownMain = pr(1, "main", "own-hotfix");
  const reviewingMain = pr(2, "main", "review-hotfix");
  reviewingMain.author.login = "contributor";
  reviewingMain.reviewRequests = [{ login: "author" }];
  const ownDefault = pr(3, "develop", "own-default");
  const reviewingDefault = pr(4, "develop", "review-default");
  reviewingDefault.author.login = "contributor";
  reviewingDefault.reviewedBy = "author";
  const ownChild = pr(5, "own-hotfix", "own-child");
  const reviewingChild = pr(6, "review-hotfix", "review-child");
  reviewingChild.author.login = "contributor";
  reviewingChild.reviewRequests = [{ login: "author" }];
  const ownHotfix = pr(7, "hotfix", "own-patch");
  const reviewingHotfix = pr(8, "hotfix", "review-patch");
  reviewingHotfix.author.login = "contributor";
  reviewingHotfix.reviewRequests = [{ login: "author" }];
  const output = render(
    [
      ownMain,
      reviewingMain,
      ownDefault,
      reviewingDefault,
      ownChild,
      reviewingChild,
      ownHotfix,
      reviewingHotfix,
    ],
    "author",
    { ...target, trunk: "develop" },
  );
  const authored = section(output, "Authored");
  const reviewing = section(output, "Reviewing");
  expect(treePRs(authored)).toEqual(["#1", "#5", "#3", "#7"]);
  expect(tablePRs(authored)).toEqual(["#1", "#5", "#3", "#7"]);
  expect(treePRs(reviewing)).toEqual(["#2*", "#6*", "#4*", "#8*"]);
  expect(tablePRs(reviewing)).toEqual(["#2*", "#6*", "#4*", "#8*"]);
  expect(authored).toContain("\nmain\n└─ #1 テスト\n   └─ #5 テスト");
  expect(reviewing).toContain("\nmain\n└─ #2* テスト\n   └─ #6* テスト");
  for (const group of [authored, reviewing]) {
    expect(group).toContain("\ndevelop\n");
    expect(group).toContain("\nhotfix\n");
    expect(group).toMatch(/Title\s+Diff\s+develop\s+Conflict/);
  }
});

test("見出しなしのチェック結果・PR・Title の順で、成功・失敗・待機・なし・不明を表示する", () => {
  const prs: PR[] = ["SUCCESS", "FAILURE", "PENDING", null].map((state, index) => {
    const p = pr(index + 1);
    p.title = "Example";
    p.detail.headCommit = {
      nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }],
    };
    return p;
  });
  prs.push({ ...pr(5), title: "Unknown", detail: undefined });
  const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
  const output = withStdoutTTY(false, () => render(prs, "author", target, [], now, "UTC"));
  const list = output.split("\nPRs\n")[1]?.trimEnd().split("\n").slice(1) ?? [];
  expect(list[0]).toMatch(/^  PR\s+Title\s+Diff\s+main\s+Conflict/);
  expect(list.slice(1).map((line) => line.slice(0, 4))).toEqual([
    "✓ #1",
    "✗ #2",
    "? #3",
    "  #4",
    "? #5",
  ]);
  expect(list[0]?.indexOf("PR")).toBe(2);
  expect(list[0]?.indexOf("Title")).toBe(list[1]?.indexOf("Example"));
  expect(output).not.toContain("Checks");
  expect(output).toContain("├─ #1 Example");
  expect(output).not.toContain("├─ ✓");

  const terminal = inTerminal(
    new URL("./render.mts", import.meta.url),
    `m.render(${JSON.stringify(prs)}, "author", ${JSON.stringify(target)}, [], (await import("temporal-polyfill-lite")).Temporal.Instant.from("2026-10-09T12:00:00Z"), "UTC")`,
  );
  expect(terminal).toContain("\u001B[32m✓\u001B[39m ");
  expect(terminal).toContain("\u001B[31m✗\u001B[39m ");
  expect(terminal).toContain("\u001B[33m?\u001B[39m ");
  expect(terminal).toContain("\n  \u001B]8;;https://github.com/org/repo/pull/4");
  expect(stripVTControlCharacters(terminal)).toBe(output);
});

test("main 宛と Approved を別々のチェックで表示する", () => {
  const root = pr(1);
  const child = pr(2, "feature", "child");
  root.detail.reviews.nodes = [review("APPROVED")];
  child.detail.reviews.nodes = [review("APPROVED")];
  const output = render([child, root], "author", target);
  const rows = output.split("\n").filter((line) => /^[✓✗? ] #\d+\s/.test(line));
  expect(rows[0]?.match(/✓/g)).toHaveLength(2);
  expect(rows[1]?.match(/✓/g)).toHaveLength(1);
  expect(output).not.toContain("main宛・Approved:");
});
test("他の作者の親 PR だけ番号に印を付け、タイトルと作者名を混ぜない", () => {
  const ancestor = pr(5, "main", "ancestor");
  ancestor.author.login = "another-author";
  const parent = pr(2, "ancestor", "parent");
  parent.author.login = "other-author";
  const child = pr(1, "parent", "child");
  child.author.login = "contributor";
  const root = pr(3, "main", "root");
  root.author.login = "contributor";
  parent.detail.reviews.nodes = [review("APPROVED")];
  root.detail.reviews.nodes = [review("APPROVED")];
  const output = render([child, parent, ancestor, root, pr(4)], "Contributor", target);
  expect(output.split("\n")[1]).toBe("org/repo / Contributor");
  const [tree, list] = output.split("\nPRs\n");
  expect(tree).toContain("└─ #5* テスト");
  expect(tree).toContain("   └─ #2* テスト");
  expect(tree).toContain("      └─ #1 テスト");
  const rows = list?.split("\n").filter((line) => /^[✓✗? ] #\d+\*?\s/.test(line));
  expect(rows?.find((line) => line.slice(2).startsWith("#5*"))).toMatch(/^[✓✗? ] #5\*\s+テスト/);
  expect(rows?.find((line) => line.slice(2).startsWith("#2*"))).toMatch(/^[✓✗? ] #2\*\s+テスト/);
  for (const number of [1, 3]) {
    expect(rows?.find((line) => line.slice(2).startsWith("#" + number + " "))).toMatch(
      /^[✓✗? ] #\d+\s+テスト/,
    );
  }
  expect(output.match(/#\d+\*/g)).toHaveLength(4);
  expect(output.match(/\* PR by another author/g)).toHaveLength(1);
  expect(output).not.toContain("[parent");
  expect(output).not.toContain("other-author");
  expect(output).not.toContain("another-author");
  expect(output).not.toContain("#4");
});
test("分岐と階層をツリー表示し、ツリーは全文、一覧は省略した件名を同じ順序で表示する", () => {
  const parent = pr(4, "main", "parent");
  parent.title = "親の件名";
  const child = pr(3, "parent", "child");
  child.title = "子の件名";
  const sibling = pr(5, "parent", "sibling");
  sibling.title = "兄弟の件名";
  const leaf = pr(6, "child", "leaf");
  leaf.title = "孫の件名";
  const other = pr(51, "main", "other");
  other.title = "長".repeat(31);
  const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
  const output = render([other, leaf, child, sibling, parent], "author", target, [], now);
  const [tree, list] = output.split("\nPRs\n");
  expect(tree?.trimEnd()).toBe(
    [
      "",
      "org/repo / author",
      "2026-10-09T12:00:00Z",
      "",
      "Authored",
      "",
      "Stack",
      "",
      "main",
      "├─ #4 親の件名",
      "│  ├─ #3 子の件名",
      "│  │  └─ #6 孫の件名",
      "│  └─ #5 兄弟の件名",
      "└─ #51 " + other.title,
    ].join("\n"),
  );
  expect(list).toBeDefined();
  expect(list).toContain("長".repeat(28) + "...");
  expect(list).not.toContain(other.title);
  expect(output).not.toContain("…");
  expect(output).not.toContain("宛先");
  expect(output).not.toContain("* PR by another author");
  expect(
    list
      ?.split("\n")
      .filter((line) => /^[✓✗? ] #\d+\s/.test(line))
      .map((line) => line.match(/#\d+/)?.[0]),
  ).toEqual(["#4", "#3", "#6", "#5", "#51"]);
});
test.each([
  { label: "Open PR が0件", prs: [] },
  { label: "対象外の PR のみ", prs: [{ ...pr(), author: { login: "contributor" } }] },
])("$label なら対象情報と結果だけを表示する", ({ prs }) => {
  const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
  expect(render(prs, "author", target, [], now)).toBe(
    "\norg/repo / author\n2026-10-09T12:00:00Z\n\nNo matching open PRs.\n",
  );
});
test("Approve とコメント後のコミットはチェック・ハイフン・取得不明で表示する", () => {
  const checked = pr(1);
  checked.detail.reviews.nodes = [review("APPROVED", "指摘")];
  const unchecked = pr(2);
  unchecked.detail.reviews.nodes = [review("COMMENTED", "指摘", "2026-10-09T11:00:00Z")];
  const noComments = pr(3);
  const unknown: PR = { ...pr(4), detail: undefined };
  const output = render(
    [checked, unchecked, noComments, unknown],
    "author",
    target,
    [],
    Temporal.Instant.from("2026-10-09T12:00:00Z"),
    "UTC",
  );
  const rows = output.split("\n").filter((line) => /^[✓✗? ] #\d+\s/.test(line));
  expect(output).toMatch(
    /PR\s+Title\s+Diff\s+main\s+Conflict\s+Approved\s+Fixed\s+Commit\s+Comment\s+Reviewer/,
  );
  expect(output).not.toMatch(/^順\s/m);
  expect(output).not.toContain("コメント後commit");
  expect(rows[0]?.match(/✓/g)).toHaveLength(3);
  expect(rows[0]).toContain("3h");
  expect(rows[0]).toContain("2h");
  expect(rows[0]).not.toMatch(/ago|時間前|日前|分前/);
  expect(output.trimEnd().split("\n").at(-1)).toBe(rows.at(-1));
  expect(rows[1]?.match(/✓/g)).toHaveLength(1);
  expect(rows[2]?.match(/✓/g)).toHaveLength(1);
  expect(rows[1]).not.toMatch(/あり|なし/);
  expect(rows[2]).not.toMatch(/あり|なし/);
  expect(rows[3]?.slice(2).match(/\?/g)).toHaveLength(4);
  expect(rows[1]).toMatch(/-\s+-\s+2h\s+1 \/\s+1h/);
  expect(rows[2]).toMatch(/-\s+-\s+2h\s+-\s+-$/);
});
test.each(["Authored", "Reviewing"] as const)(
  "%s でコメントが0件なら Comment 列は右詰めのハイフンだけにする",
  (name) => {
    const noComments = pr();
    noComments.title = "Example";
    if (name === "Reviewing") {
      noComments.author.login = "contributor";
      noComments.reviewRequests = [{ login: "author" }];
    }
    const output = withStdoutTTY(false, () =>
      render(
        [noComments],
        "author",
        target,
        [],
        Temporal.Instant.from("2026-10-09T12:00:00Z"),
        "UTC",
      ),
    );
    const group = section(output, name);
    const end = tableHeader(group).indexOf("Comment") + "Comment".length;
    expect(tableRows(group)[0]?.slice(end - 7, end)).toBe("      -");
  },
);
test("時間の列を桁数に関係なく右詰めする", () => {
  const first = pr(1);
  first.title = "First";
  first.detail.reviews.nodes = [review("COMMENTED", "指摘", "2026-09-29T12:00:00Z")];
  first.detail.commits.nodes[0].commit.committedDate = "2026-10-09T02:00:00Z";
  const second = pr(2);
  second.title = "Second";
  second.detail.reviews.nodes = [review("COMMENTED", "指摘", "2026-10-09T11:51:00Z")];
  second.detail.commits.nodes[0].commit.committedDate = "2026-10-09T11:59:00Z";
  const output = render(
    [first, second],
    "author",
    target,
    [],
    Temporal.Instant.from("2026-10-09T12:00:00Z"),
    "UTC",
  );
  const [header = "", row1 = "", row2 = ""] = output
    .split("\n")
    .filter((line) => /^(?:  PR\s|[✓✗? ] #\d+\s)/.test(line));
  expect(row1.indexOf("10d") + 3).toBe(header.indexOf("Comment") + 7);
  expect(row2.indexOf("9m") + 2).toBe(header.indexOf("Comment") + 7);
  expect(row1.indexOf("10h") + 3).toBe(header.indexOf("Commit") + 6);
  expect(row2.indexOf("1m") + 2).toBe(header.indexOf("Commit") + 6);
});
describe.each(["Authored", "Reviewing"] as const)(
  "コメント列の共通幅（最大件数: %s）",
  (largest) => {
    const layout = () => {
      const short = pr(1, "main", "short");
      short.detail.reviews.nodes = [review("COMMENTED", "Please adjust", "2026-10-09T11:51:00Z")];
      const many = pr(2, "main", "many");
      many.detail.reviews.nodes = Array.from({ length: 100 }, () =>
        review("COMMENTED", "Please adjust", "2026-09-29T12:00:00Z"),
      );
      const old = pr(3, "main", "old");
      old.detail.reviews.nodes = Array.from({ length: 12 }, () =>
        review("COMMENTED", "Please adjust", "2023-05-24T12:00:00Z"),
      );
      const requested = largest === "Reviewing" ? many : old;
      requested.author.login = "contributor";
      requested.reviewRequests = [{ login: "author" }];
      const noComments = pr(4, "main", "empty");
      const incomplete = pr(5, "main", "incomplete");
      incomplete.detail.reviews.nodes = [review("COMMENTED", "Please adjust")];
      incomplete.detail.reviews.pageInfo.hasPreviousPage = true;
      const unknown = { ...pr(6, "main", "unknown"), detail: undefined };
      const unrelated = pr(7, "main", "unrelated");
      unrelated.author.login = "contributor";
      unrelated.detail.reviews.nodes = Array.from({ length: 1000 }, () =>
        review("COMMENTED", "Please adjust", "1900-01-01T12:00:00Z"),
      );
      const prs = [short, many, old, noComments, incomplete, unknown, unrelated];
      for (const p of prs) {
        p.title = "Example";
      }
      const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
      const output = withStdoutTTY(false, () => render(prs, "author", target, [], now, "UTC"));
      return { prs, output };
    };
    test("件数と経過時間をそれぞれ右詰めし、0件と不明も同じ幅で表示する", () => {
      const { output } = layout();
      const header = tableHeader(output);
      const end = header.indexOf("Comment") + "Comment".length;
      const cells = new Map(
        tableRows(output).map((row) => [row.match(/#\d+/)?.[0], row.slice(end - 11, end)]),
      );
      expect(cells).toEqual(
        new Map([
          ["#1", "  1 /    9m"],
          ["#2", "100 /   10d"],
          ["#3", " 12 / 1234d"],
          ["#4", "          -"],
          ["#5", "  ? /     -"],
          ["#6", "  ? /     -"],
        ]),
      );
    });
    test("両方の表で区切りと後続列の位置を揃え、表示対象外の値で幅を広げない", () => {
      const { output } = layout();
      const authored = section(output, "Authored");
      const reviewing = section(output, "Reviewing");
      const headers = [tableHeader(authored), tableHeader(reviewing)];
      const end = headers[0].indexOf("Comment") + "Comment".length;
      expect(headers[1].indexOf("Comment") + "Comment".length).toBe(end);
      for (const row of tableRows(output)) {
        if (/^[✓✗? ] #4\s/.test(row)) {
          expect(row).not.toContain(" / ");
        } else {
          expect(row.indexOf(" / ") + 1).toBe(end - 7);
        }
      }
      expect(headers[0].indexOf("Reviewer")).toBe(end + 1);
      expect(headers[1].indexOf("Author")).toBe(end + 1);
      expect(output).not.toContain("#7");
    });
    test("色・リンク付きの端末出力でも桁揃えを維持する", () => {
      const { prs, output } = layout();
      const terminal = inTerminal(
        new URL("./render.mts", import.meta.url),
        `m.render(${JSON.stringify(prs.slice(0, -1))}, "author", ${JSON.stringify(target)}, [], (await import("temporal-polyfill-lite")).Temporal.Instant.from("2026-10-09T12:00:00Z"), "UTC")`,
      );
      expect(stripVTControlCharacters(terminal)).toBe(output);
    });
  },
);
test("追加行数と削除行数をそれぞれ右詰めする", () => {
  const large = pr(1);
  large.additions = 2014;
  large.deletions = 3205;
  const small = pr(2);
  small.additions = 65;
  small.deletions = 2;
  const rows = render([large, small], "author", target)
    .split("\n")
    .filter((line) => /^[✓✗? ] #\d+\s/.test(line));
  expect(rows[0]).toContain("+2014 -3205");
  expect(rows[1]).toContain("  +65    -2");
});
test("main・Conflict・Approved・Fixed の値を各列の右端に揃える", () => {
  const checked = pr(1);
  checked.author.login = "other-author";
  checked.title = "Checked";
  checked.detail.reviews.nodes = [review("APPROVED", "指摘")];
  const unchecked = pr(2, "feature", "child");
  unchecked.title = "Unchecked";
  const unknown: PR = {
    ...pr(3, "main", "unknown"),
    title: "Unknown",
    detail: undefined,
  };
  const output = render([checked, unchecked, unknown], "author", target);
  const [header = "", ...rows] = output
    .split("\n")
    .filter((line) => /^(?:  PR\s|[✓✗? ] #\d+\*?\s)/.test(line));
  const columns = ["main", "Conflict", "Approved", "Fixed"].map(
    (label) => header.indexOf(label) + label.length - 1,
  );
  expect(columns.map((column) => rows[0]?.[column])).toEqual(["✓", "-", "✓", "✓"]);
  expect(columns.map((column) => rows[1]?.[column])).toEqual(["-", "-", "-", "-"]);
  expect(columns.map((column) => rows[2]?.[column])).toEqual(["✓", "?", "?", "?"]);
});
test("PR タイトル以外は英語で表示し、表の下に摘要を出さない", () => {
  const parent = pr(1, "main", "parent");
  parent.title = "親のタイトル";
  parent.author.login = "contributor";
  const child = pr(2, "parent", "child");
  child.title = "子のタイトル";
  const reviewed = pr(3);
  reviewed.title = "レビュー済みのタイトル";
  reviewed.detail.reviews.nodes = [review("COMMENTED")];
  const unknown: PR = { ...pr(4), title: "不明のタイトル", detail: undefined };
  const output = render([child, parent, reviewed, unknown], "author", target);
  expect(output).toContain("#1* 親のタイトル");
  expect(output).not.toContain("Not requested");
  expect(output).toContain("reviewer");
  expect(output).not.toContain("Reviewed");
  expect(output).toContain("Unknown");
  const withoutTitles = [parent, child, reviewed, unknown].reduce(
    (text, p) => text.replaceAll(p.title, ""),
    output,
  );
  expect(withoutTitles).not.toMatch(/[^\u0020-\u007E\n✓├─└│]/u);
  expect(output.trimEnd().split("\n").at(-1)).toMatch(/^\? #4\s/);
  expect(render([], "author", target, ["Fetch failed"])).toMatch(/\nWarning: Fetch failed$/);
});
test.each([
  { label: "成功", state: "SUCCESS", highlighted: true },
  { label: "チェックなし", state: null, highlighted: true },
  { label: "失敗", state: "FAILURE", highlighted: false },
  { label: "エラー", state: "ERROR", highlighted: false },
  { label: "実行中", state: "PENDING", highlighted: false },
  { label: "待機中", state: "EXPECTED", highlighted: false },
  { label: "不明な状態", state: "UNRECOGNIZED", highlighted: false },
  { label: "最新コミット未取得", state: undefined, highlighted: false },
])("CIが「$label」の場合の一覧の番号・タイトルの強調", ({ state, highlighted }) => {
  const p = pr(12);
  p.title = "Example title";
  p.detail.reviews.nodes = [review("APPROVED")];
  p.detail.headCommit.nodes =
    state === undefined
      ? []
      : [{ commit: { statusCheckRollup: state === null ? null : { state } } }];
  const output = inTerminal(
    new URL("./render.mts", import.meta.url),
    `m.render(${JSON.stringify([p])}, "author", ${JSON.stringify(target)})`,
  );
  const row = output
    .split("\n")
    .find((line) => stripVTControlCharacters(line).slice(2).startsWith("#12 "));
  expect(row).toBeDefined();
  expect(row?.split("\u001B[92m")).toHaveLength(highlighted ? 3 : 1);
  expect(row).toContain(
    "\u001B]8;;https://github.com/org/repo/pull/12\u001B\\" +
      (highlighted ? "\u001B[92mExample title\u001B[39m" : "Example title") +
      "\u001B]8;;\u001B\\",
  );
});
test.each([
  {
    label: "指定した作者・Ready",
    login: "Author",
    isDraft: false,
    listTitle: "\u001B[92mParent title\u001B[39m",
  },
  {
    label: "指定した作者・Draft",
    login: "Author",
    isDraft: true,
    listTitle: "\u001B[2mParent title\u001B[22m",
  },
  {
    label: "他の作者・Ready",
    login: "other-author",
    isDraft: false,
    listTitle: "\u001B]8;;https://github.com/org/repo/pull/1\u001B\\Parent title\u001B]8;;\u001B\\",
  },
  {
    label: "他の作者・Draft",
    login: "other-author",
    isDraft: true,
    listTitle: "\u001B[2mParent title\u001B[22m",
  },
])(
  "スタックツリーのタイトルは作者・状態によらず薄色（$label）",
  ({ login, isDraft, listTitle }) => {
    const parent = pr(1, "main", "parent");
    parent.title = "Parent title";
    parent.author.login = login;
    parent.isDraft = isDraft;
    parent.detail.reviews.nodes = [review("APPROVED")];
    const child = pr(2, "parent", "child");
    child.title = "Child title";
    const output = inTerminal(
      new URL("./render.mts", import.meta.url),
      `m.render(${JSON.stringify([parent, child])}, "author", ${JSON.stringify(target)})`,
    );
    const lines = output.split("\n");
    const treeLine = lines.find((line) => stripVTControlCharacters(line).includes("─ #1"));
    const listLine = lines.find((line) => stripVTControlCharacters(line).slice(2).startsWith("#1"));
    expect(treeLine).toContain("\u001B[2mParent title\u001B[22m");
    expect(treeLine).not.toContain("\u001B[92m");
    expect(listLine).toContain(listTitle);
  },
);
test("ツリーと一覧の PR タイトルを番号と同じ PR へのリンクにし、空白で列を揃える", () => {
  const parent = pr(21, "main", "parent");
  parent.title = "  短い\n\t件名\u0007  ";
  const child = pr(22, "parent", "child");
  child.title = "省".repeat(31);
  const prs = [child, parent];
  const destination = { ...target, repo: "example/project" };
  const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
  const plain = withStdoutTTY(false, () => render(prs, "author", destination, [], now, "UTC"));
  const output = withStdoutTTY(true, () => render(prs, "author", destination, [], now, "UTC"));
  const [tree, list] = withoutColors(output).split("\nPRs\n");
  for (const [number, title, shortened] of [
    [21, "短い 件名", "短い 件名"],
    [22, child.title, "省".repeat(28) + "..."],
  ] as const) {
    const start = "\u001B]8;;https://github.com/example/project/pull/" + number + "\u001B\\";
    const end = "\u001B]8;;\u001B\\";
    for (const [view, label] of [
      [tree, title],
      [list, shortened],
    ] as const) {
      expect(view?.split(start + "#" + number + end)).toHaveLength(2);
      expect(view?.split(start + label + end)).toHaveLength(2);
    }
  }
  expect(stripVTControlCharacters(output)).toBe(plain);
  expect(plain).not.toContain("\u001B");
});
test("対応ターミナルだけ色付けし、パイプ出力と NO_COLOR では色を付けない", () => {
  const script = fileURLToPath(new URL("./render.mts", import.meta.url));
  const draft = pr();
  draft.isDraft = true;
  draft.reviewRequests = [{ login: "Author" }];
  const missing = pr(3);
  missing.detail.commits.nodes = [];
  const approved = pr(4, "main", "approved");
  approved.author.login = "other-author";
  approved.detail.reviews.nodes = [review("APPROVED")];
  const child = pr(5, "approved", "child");
  child.detail.reviews.nodes = [review("APPROVED")];
  child.reviewRequests = [{ login: "Author" }, { login: "other-reviewer" }];
  const conflicting = pr(6, "main", "conflicting");
  conflicting.detail.reviews.nodes = [review("APPROVED")];
  conflicting.detail.mergeable = "CONFLICTING";
  const calculating = pr(7, "main", "calculating");
  calculating.detail.reviews.nodes = [review("APPROVED")];
  calculating.detail.mergeable = "UNKNOWN";
  const otherDraft = pr(8, "main", "other-draft");
  otherDraft.author.login = "other-author";
  otherDraft.isDraft = true;
  otherDraft.detail.reviews.nodes = [review("APPROVED")];
  const draftChild = pr(9, "other-draft", "draft-child");
  const ownApproved = pr(10, "main", "own-approved");
  ownApproved.author.login = "Author";
  ownApproved.detail.reviews.nodes = [review("APPROVED")];
  const prs: PR[] = [
    draft,
    { ...pr(2), detail: undefined },
    missing,
    approved,
    child,
    conflicting,
    calculating,
    otherDraft,
    draftChild,
    ownApproved,
  ];
  const now = Temporal.Instant.from("2026-10-09T12:00:00Z");
  const plain = render(prs, "author", target, [], now, "UTC");
  for (const [isTTY, forceColor, noColor, colored] of [
    [true, "1", undefined, true],
    [false, "1", undefined, false],
    [true, undefined, "1", false],
  ] as const) {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { WriteStream } from "node:tty";
import { Temporal } from "temporal-polyfill-lite";
import { render } from ${JSON.stringify(script)};
process.stdout.isTTY = ${isTTY};
process.stdout.getColorDepth = WriteStream.prototype.getColorDepth;
process.stdout.write(render(${JSON.stringify(prs)}, "author", ${JSON.stringify(target)}, [], Temporal.Instant.from(${JSON.stringify(now.toString())}), "UTC"));`,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          FORCE_COLOR: forceColor,
          NO_COLOR: noColor,
          NODE_DISABLE_COLORS: undefined,
        },
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout.includes("\u001B[")).toBe(colored);
    expect(result.stdout.includes("\u001B]8;;")).toBe(isTTY);
    expect(stripVTControlCharacters(result.stdout)).toBe(plain);
    if (isTTY) {
      for (const p of prs) {
        const link =
          "\u001B]8;;https://github.com/org/repo/pull/" +
          p.number +
          "\u001B\\#" +
          p.number +
          "\u001B]8;;\u001B\\";
        expect(result.stdout.split(link)).toHaveLength(3);
        const titleLink =
          "\u001B]8;;https://github.com/org/repo/pull/" +
          p.number +
          "\u001B\\" +
          p.title +
          "\u001B]8;;\u001B\\";
        expect(withoutColors(result.stdout).split(titleLink)).toHaveLength(3);
      }
    }
    if (colored) {
      const treeLines = result.stdout
        .split("\n")
        .filter((line) => /[├└]─ #\d/.test(stripVTControlCharacters(line)));
      expect(treeLines).toHaveLength(prs.length);
      for (const treeLine of treeLines) {
        expect(treeLine).toContain("\u001B[2mテスト\u001B[22m");
        expect(treeLine).not.toContain("\u001B[92m");
      }
      expect(result.stdout).toContain("\u001B[32m");
      expect(result.stdout).toContain("\u001B[2m");
      expect(result.stdout).toContain("\u001B[33m");
      expect(result.stdout).toContain("\u001B[1mStack\u001B[22m\n\nmain\n");
      expect(result.stdout).toContain("\u001B[1mPRs\u001B[22m");
      expect(result.stdout).toContain("\u001B[1m\u001B[2m  PR ");
      expect(result.stdout).toContain(
        "\u001B]8;;https://github.com/org/repo/pull/1\u001B\\\u001B[2mテスト\u001B[22m\u001B]8;;\u001B\\",
      );
      const firstRow = result.stdout
        .split("\n")
        .find((line) => stripVTControlCharacters(line).slice(2).startsWith("#1 "));
      expect(firstRow).toContain("テスト");
      expect(firstRow).toContain("\u001B[2mテスト");
      expect(firstRow).toContain("\u001B[32m+123\u001B[39m \u001B[31m-456\u001B[39m");
      const row = result.stdout
        .split("\n")
        .find((line) => stripVTControlCharacters(line).slice(2).startsWith("#3 "));
      expect(row).toContain("\u001B[2m      -\u001B[22m");
      expect(row).toContain("\u001B[2m     -\u001B[22m");
      expect(row).toContain("\u001B[2m-\u001B[22m");
      const highlighted = result.stdout
        .split("\n")
        .find((line) => stripVTControlCharacters(line).slice(2).startsWith("#10 "));
      expect(highlighted?.split("\u001B[92m")).toHaveLength(3);
      expect(highlighted).toContain("\u001B[92mテスト");
      const otherReadyRow = result.stdout
        .split("\n")
        .find((line) => stripVTControlCharacters(line).slice(2).startsWith("#4*"));
      const otherDraftRow = result.stdout
        .split("\n")
        .find((line) => stripVTControlCharacters(line).slice(2).startsWith("#8*"));
      for (const otherRow of [otherReadyRow, otherDraftRow]) {
        expect(otherRow).toBeDefined();
        expect(otherRow).not.toContain("\u001B[92m");
        expect(otherRow).toContain("\u001B[32m*\u001B[39m");
      }
      expect(otherReadyRow).not.toContain("\u001B[2mテスト");
      expect(otherDraftRow).toContain("\u001B[2mテスト");
      const otherReadyTree = result.stdout
        .split("\n")
        .find((line) => stripVTControlCharacters(line).includes("─ #4* "));
      const otherDraftTree = result.stdout
        .split("\n")
        .find((line) => stripVTControlCharacters(line).includes("─ #8* "));
      expect(otherReadyTree).toContain(
        "\u001B[32m*\u001B[39m \u001B]8;;https://github.com/org/repo/pull/4\u001B\\\u001B[2mテスト\u001B[22m\u001B]8;;\u001B\\",
      );
      expect(otherReadyTree).not.toContain("\u001B[92m");
      expect(otherDraftTree).toContain(
        "\u001B[32m*\u001B[39m \u001B]8;;https://github.com/org/repo/pull/8\u001B\\\u001B[2mテスト\u001B[22m\u001B]8;;\u001B\\",
      );
      expect(result.stdout).toContain("\u001B[32m*\u001B[39m PR by another author");
      for (const number of [1, 2, 3, 5, 6, 7, 9]) {
        const normal = result.stdout.split("\n").find((line) =>
          stripVTControlCharacters(line)
            .slice(2)
            .startsWith("#" + number + " "),
        );
        expect(normal).toBeDefined();
        expect(normal).not.toContain("\u001B[92m");
      }
      const conflictRow = result.stdout
        .split("\n")
        .find((line) => stripVTControlCharacters(line).slice(2).startsWith("#6 "));
      expect(conflictRow).toContain("\u001B[31m       ✓\u001B[39m");
      expect(conflictRow?.split("\u001B[31m")).toHaveLength(3);
    }
  }
});
test("宛先ブランチの列はブランチ名を見出しにし、値を見出しの右端に揃える", () => {
  const p = pr(1, "production");
  p.title = "Production";
  const output = render([p], "author", {
    repo: "org/repo",
    trunk: "production",
  });
  const [header = "", row = ""] = output
    .split("\n")
    .filter((line) => /^(?:  PR\s|[✓✗? ] #\d+\s)/.test(line));
  expect(header).toMatch(/Title\s+Diff\s+production\s+Conflict/);
  expect(row[header.indexOf("production") + "production".length - 1]).toBe("✓");
});
test("複数人の Reviewer だけ先頭5文字にし、対応表を一覧の下にまとめる", () => {
  const multiple = pr(1);
  multiple.reviewRequests = [{ login: "bravo-reviewer" }, { login: "alpha-reviewer" }];
  const single = pr(2);
  single.reviewRequests = [{ login: "single-reviewer" }];
  const repeated = pr(3);
  repeated.reviewRequests = [{ login: "alpha-reviewer" }, { login: "delta-reviewer" }];
  const output = render([multiple, single, repeated], "author", target);
  const rows = output.split("\n").filter((line) => /^[✓✗? ] #\d+\s/.test(line));
  expect(rows[0]).toMatch(/alpha, bravo$/);
  expect(rows[1]).toMatch(/single-reviewer$/);
  expect(rows[2]).toMatch(/alpha, delta$/);
  expect(output.split("\nAbbreviations\n\n")[1]).toBe(
    ["alpha  alpha-reviewer", "bravo  bravo-reviewer", "delta  delta-reviewer", ""].join("\n"),
  );
  expect(output.indexOf("\nAbbreviations\n")).toBeGreaterThan(output.indexOf("  #3 "));
});
test("1人だけの場合と5文字以下の名前だけの場合は対応表を出さない", () => {
  const single = pr(1);
  single.reviewRequests = [{ login: "single-reviewer" }];
  const short = pr(2);
  short.reviewRequests = [{ login: "beta" }, { login: "alpha" }];
  const output = render([single, short], "author", target);
  expect(output).not.toContain("\nAbbreviations\n");
  expect(output).toMatch(/alpha, beta\n$/);
});
test("先頭5文字が同じ Reviewer は対応表で全員を併記する", () => {
  const p = pr();
  p.reviewRequests = [{ login: "reviewer-b" }, { login: "reviewer-a" }];
  const output = render([p], "author", target);
  expect(output).toContain("revie, revie\n");
  expect(output).toContain("revie  reviewer-a, reviewer-b\n");
});
test.each([
  { multiple: false, submitted: false, label: "Reviewer-alpha" },
  { multiple: true, submitted: false, label: "Revie" },
  { multiple: true, submitted: true, label: "Revie" },
])(
  "Reviewer 列の指定ユーザーだけ既存の緑色にする（複数: $multiple、投稿済み: $submitted）",
  ({ multiple, submitted, label }) => {
    const p = pr();
    const login = "Reviewer-alpha";
    p.reviewRequests = submitted ? [] : [{ login }];
    if (submitted) {
      p.detail.reviews.nodes = [review("APPROVED", "", undefined, login)];
    }
    if (multiple) {
      p.reviewRequests.push({ login: "Reviewer-beta" });
    }
    const output = inTerminal(
      new URL("./render.mts", import.meta.url),
      `m.render(${JSON.stringify([p])}, "reviewer-alpha", ${JSON.stringify(target)})`,
    );
    const row = output
      .split("\n")
      .find((line) => /^[✓✗? ] #1\*\s/.test(stripVTControlCharacters(line)));
    const link = (name: string, text: string) =>
      "\u001B]8;;https://github.com/" + name + "\u001B\\" + text + "\u001B]8;;\u001B\\";
    const expected = "\u001B[32m" + link(login, label) + "\u001B[39m";
    expect(
      row?.endsWith(multiple ? expected + ", " + link("Reviewer-beta", "Revie") : expected),
    ).toBe(true);
  },
);
test("端末では一覧と対応表のReviewer名をGitHubアカウントへのリンクにする", () => {
  const script = fileURLToPath(new URL("./render.mts", import.meta.url));
  const p = pr();
  p.reviewRequests = [{ login: "alpha-reviewer" }, { login: "bravo-reviewer" }];
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `process.stdout.isTTY = true;
process.stdout.write((await import(${JSON.stringify(script)})).render(${JSON.stringify([p])}, "author", ${JSON.stringify(target)}));`,
    ],
    { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } },
  );
  expect(result.status).toBe(0);
  const link = (login: string, label: string) =>
    "\u001B]8;;https://github.com/" + login + "\u001B\\" + label + "\u001B]8;;\u001B\\";
  expect(result.stdout.split(link("alpha-reviewer", "alpha"))).toHaveLength(3);
  expect(result.stdout.split(link("bravo-reviewer", "bravo"))).toHaveLength(3);
  expect(result.stdout).toContain(link("alpha-reviewer", "alpha-reviewer"));
  expect(result.stdout).toContain(link("bravo-reviewer", "bravo-reviewer"));
});
