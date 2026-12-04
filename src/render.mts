import { Temporal } from "temporal-polyfill-lite";

import { cell } from "./cell.mts";
import { clean } from "./clean.mts";
import { facts } from "./facts.mts";
import { githubAccount } from "./github-account.mts";
import { indicator } from "./indicator.mts";
import { mergeOrder } from "./merge-order.mts";
import { parentOf } from "./parent-of.mts";
import { prLink } from "./pr-link.mts";
import { prNumber } from "./pr-number.mts";
import { relativeTime } from "./relative-time.mts";
import { reviewerNames } from "./reviewer-names.mts";
import { styled } from "./styled.mts";
import { tableTitle } from "./table-title.mts";
import type { PR, Target } from "./types.mts";
import { width } from "./width.mts";

export const render = (
  all: PR[],
  author: string,
  target: Target,
  warnings: string[] = [],
  now: Temporal.Instant = Temporal.Now.instant(),
  timeZone?: string,
): string => {
  const selectedAuthor = author.toLowerCase();
  const otherAuthor = (pr: PR): boolean => pr.author.login.toLowerCase() !== selectedAuthor;
  const numberLabel = (pr: PR): string => "#" + pr.number + (otherAuthor(pr) ? "*" : "");
  const displayNumber = (pr: PR, size = 0, highlight: "none" | "greenBright" = "none"): string =>
    styled(highlight, prNumber(target.repo, pr.number)) +
    (otherAuthor(pr) ? styled("green", "*") : "") +
    " ".repeat(Math.max(0, size - width(numberLabel(pr))));
  const groups = [
    { name: "Authored", ordered: mergeOrder(all, author, target.trunk, (pr) => !otherAuthor(pr)) },
    { name: "Reviewing", ordered: mergeOrder(all, author, target.trunk, otherAuthor) },
  ].filter((group) => group.ordered.length);
  const displayed = groups.flatMap((group) => group.ordered);
  const numberWidth = Math.max(7, ...displayed.map((pr) => width(numberLabel(pr))));
  const titleWidth = Math.max(
    width("Title"),
    ...displayed.map((pr) => width(tableTitle(pr.title))),
  );
  const additionsWidth = Math.max(2, ...displayed.map((pr) => width("+" + pr.additions)));
  const deletionsWidth = Math.max(2, ...displayed.map((pr) => width("-" + pr.deletions)));
  const diffWidth = Math.max(width("Diff"), additionsWidth + 1 + deletionsWidth);
  const displayedFacts = displayed.map(facts);
  const commentCountWidth = Math.max(
    1,
    ...displayedFacts.map((f) => width(String(f.commentCount ?? "?"))),
  );
  const commentTimeWidth = Math.max(
    3,
    ...displayedFacts.map((f) => width(relativeTime(f.commentAt, now, timeZone))),
  );
  const commentWidth = commentCountWidth + 3 + commentTimeWidth;
  const trunkWidth = width(clean(target.trunk));
  const authorWidth = width("Author");
  const lines = ["", target.repo + " / " + author, now.toString(), ""];
  if (groups.some((group) => group.ordered.some(otherAuthor))) {
    lines.push(styled("green", "*") + " PR by another author", "");
  }
  const abbreviations = new Map<string, string[]>();
  const abbreviate = (name: string): string => {
    const short = [...name].slice(0, 5).join("");
    if (short !== name) {
      abbreviations.set(short, reviewerNames([...(abbreviations.get(short) ?? []), name]));
    }
    return short;
  };
  const displayAuthor = (name: string): string => {
    const short = abbreviate(name);
    return githubAccount(name, short) + cell("", authorWidth - width(short));
  };
  const displayReviewer = (name: string, label = name): string =>
    styled(name.toLowerCase() === selectedAuthor ? "green" : "none", githubAccount(name, label));
  const reviewers = (names: string[] | null): string => {
    if (names === null) {
      return "Unknown";
    }
    if (names.length < 2) {
      return names.length ? displayReviewer(names[0] ?? "") : styled("dim", "-");
    }
    return names.map((name) => displayReviewer(name, abbreviate(name))).join(", ");
  };
  const renderGroup = (ordered: PR[], showAuthor = false): void => {
    const roots = new Map<string, PR[]>();
    const children = new Map<number, PR[]>();
    for (const pr of ordered) {
      const parent = parentOf(ordered, pr, target.trunk);
      if (parent) {
        const siblings = children.get(parent.number) ?? [];
        siblings.push(pr);
        children.set(parent.number, siblings);
      } else {
        const siblings = roots.get(pr.baseRefName) ?? [];
        siblings.push(pr);
        roots.set(pr.baseRefName, siblings);
      }
    }
    const displayOrder: PR[] = [];
    lines.push(styled("bold", "Stack"), "");
    const draw = (siblings: PR[], prefix: string): void => {
      siblings.forEach((pr, index) => {
        const last = index === siblings.length - 1;
        lines.push(
          prefix +
            (last ? "└─ " : "├─ ") +
            displayNumber(pr) +
            " " +
            prLink(
              target.repo,
              pr.number,
              styled("dim", clean(pr.title, { preserveGraphemes: true })),
            ),
        );
        displayOrder.push(pr);
        draw(children.get(pr.number) ?? [], prefix + (last ? "   " : "│  "));
      });
    };
    for (const [base, siblings] of roots) {
      lines.push(clean(base));
      draw(siblings, "");
    }
    if (!ordered.length) {
      lines.push("No open PRs");
    }
    lines.push("", styled("bold", "PRs"));
    lines.push(
      "",
      styled(
        ["bold", "dim"],
        [
          cell("", 1),
          cell("PR", numberWidth),
          cell("Title", titleWidth),
          cell("Diff", diffWidth),
          cell(target.trunk, trunkWidth),
          cell("Conflict", 8),
          cell("Approved", 8),
          cell("Fixed", 5),
          cell("Commit", 6, "right"),
          cell("Comment", commentWidth, "right"),
          ...(showAuthor ? [cell("Author", authorWidth)] : []),
          "Reviewer",
        ].join(" "),
      ),
    );
    displayOrder.forEach((pr) => {
      const f = facts(pr);
      const checks = { success: "✓", failure: "✗", pending: "?", none: "", unknown: "?" }[f.checks];
      const title = tableTitle(pr.title);
      const titleCell = cell(title, 0, "left", undefined, { preserveGraphemes: true });
      const additions = "+" + pr.additions;
      const deletions = "-" + pr.deletions;
      const highlight =
        !otherAuthor(pr) &&
        pr.baseRefName === target.trunk &&
        f.approved === true &&
        f.conflict === false &&
        (f.checks === "success" || f.checks === "none")
          ? "greenBright"
          : "none";
      lines.push(
        [
          cell(checks, 1, "left", f.checks === "failure" ? "red" : undefined),
          displayNumber(pr, numberWidth, highlight),
          prLink(target.repo, pr.number, styled(pr.isDraft ? "dim" : highlight, titleCell)) +
            cell("", titleWidth - width(title)),
          " ".repeat(additionsWidth - width(additions)) +
            styled("green", additions) +
            " " +
            " ".repeat(deletionsWidth - width(deletions)) +
            styled("red", deletions) +
            " ".repeat(diffWidth - additionsWidth - 1 - deletionsWidth),
          indicator(pr.baseRefName === target.trunk, trunkWidth),
          indicator(f.conflict, 8, "red"),
          indicator(f.approved, 8),
          indicator(f.after === "不明" ? null : f.after === "あり", 5),
          cell(relativeTime(f.commitAt, now, timeZone), 6, "right"),
          f.commentCount === 0
            ? cell("-", commentWidth, "right")
            : cell(f.commentCount ?? "?", commentCountWidth, "right") +
              " / " +
              cell(relativeTime(f.commentAt, now, timeZone), commentTimeWidth, "right"),
          ...(showAuthor ? [displayAuthor(pr.author.login)] : []),
          reviewers(f.reviewers),
        ].join(" "),
      );
    });
    lines.push("");
  };
  if (!groups.length) {
    renderGroup([]);
  }
  for (const group of groups) {
    lines.push(styled("bold", group.name), "");
    renderGroup(group.ordered, group.name === "Reviewing");
  }
  if (abbreviations.size) {
    lines.push(styled("bold", "Abbreviations"), "");
    for (const short of reviewerNames([...abbreviations.keys()])) {
      const names = abbreviations.get(short) ?? [];
      lines.push(
        githubAccount(names[0] ?? short, short) +
          cell("", 5 - width(short)) +
          "  " +
          names.map((name) => githubAccount(name)).join(", "),
      );
    }
    lines.push("");
  }
  warnings.forEach((w) => lines.push("Warning: " + clean(w)));
  return lines.join("\n");
};
