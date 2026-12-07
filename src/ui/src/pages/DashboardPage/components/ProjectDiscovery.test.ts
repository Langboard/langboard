import assert from "node:assert/strict";
import test from "node:test";
import {
    buildCommandPaletteCards,
    buildProjectSearchSections,
    selectDiscoveryProjects,
    buildProjectDiscoverySections,
    buildProjectQuickSwitcherSections,
    isProjectQuickSwitcherShortcut,
    projectQuickSwitcherShortcutLabel,
    parseProjectListView,
    parseProjectDiscoverySort,
    projectDiscoverySortStorageKey,
    projectListViewStorageKey,
    searchProjects,
} from "./ProjectDiscovery.ts";

test("command palette cards keep open-card order, deduplicate board cards, and exclude inaccessible projects", () => {
    assert.deepEqual(
        buildCommandPaletteCards(
            [
                { projectUID: "allowed", cardUID: "one", title: "Recent" },
                { projectUID: "revoked", cardUID: "secret", title: "Stale" },
            ],
            [
                { projectUID: "allowed", cardUID: "one", title: "Board copy" },
                { projectUID: "allowed", cardUID: "two", title: "Current board" },
            ],
            new Set(["allowed"])
        ),
        [
            { projectUID: "allowed", cardUID: "one", title: "Recent" },
            { projectUID: "allowed", cardUID: "two", title: "Current board" },
        ]
    );
});

interface ITestProject {
    uid: string;
    title: string;
    starred: boolean;
    created_at: Date;
    last_activity_at: Date | null;
    related_to_current_user: boolean;
}

const project = (uid: string, overrides: Partial<ITestProject> = {}): ITestProject => ({
    uid,
    title: uid,
    starred: false,
    created_at: new Date("2026-09-01T00:00:00Z"),
    last_activity_at: null,
    related_to_current_user: false,
    ...overrides,
});

test("discovery keeps favorites absolute and derives recent work from actual activity", () => {
    const sections = buildProjectDiscoverySections([
        project("older", { last_activity_at: new Date("2026-09-02T00:00:00Z") }),
        project("favorite", { starred: true, last_activity_at: new Date("2026-09-01T00:00:00Z") }),
        project("newer", { last_activity_at: new Date("2026-09-03T00:00:00Z") }),
    ]);

    assert.deepEqual(
        sections.all.map(({ uid }) => uid),
        ["favorite", "newer", "older"]
    );
    assert.deepEqual(
        sections.favorites.map(({ uid }) => uid),
        ["favorite"]
    );
    assert.deepEqual(
        sections.recent.map(({ uid }) => uid),
        ["newer", "older"]
    );
});

test("recent work is bounded and never duplicates favorites", () => {
    const sections = buildProjectDiscoverySections(
        [
            project("favorite", { starred: true }),
            project("three", { last_activity_at: new Date("2026-09-03T00:00:00Z") }),
            project("two", { last_activity_at: new Date("2026-09-02T00:00:00Z") }),
            project("one", { last_activity_at: new Date("2026-09-01T00:00:00Z") }),
        ],
        2
    );

    assert.deepEqual(
        sections.recent.map(({ uid }) => uid),
        ["three", "two"]
    );
});

test("related projects are bounded and removed from the fallback recent section", () => {
    const sections = buildProjectDiscoverySections([
        project("related-newer", { related_to_current_user: true, last_activity_at: new Date("2026-09-04T00:00:00Z") }),
        project("related-older", { related_to_current_user: true, last_activity_at: new Date("2026-09-03T00:00:00Z") }),
        project("unrelated", { last_activity_at: new Date("2026-09-02T00:00:00Z") }),
    ]);

    assert.deepEqual(
        sections.related.map(({ uid }) => uid),
        ["related-newer", "related-older"]
    );
    assert.deepEqual(
        sections.recent.map(({ uid }) => uid),
        ["unrelated"]
    );
});

test("quick switcher promotes projects without rendering duplicate choices", () => {
    const sections = buildProjectQuickSwitcherSections([
        project("favorite", { starred: true }),
        project("related", { related_to_current_user: true, last_activity_at: new Date("2026-09-04T00:00:00Z") }),
        project("recent", { last_activity_at: new Date("2026-09-03T00:00:00Z") }),
        project("other", { last_activity_at: new Date("2026-09-02T00:00:00Z") }),
    ]);
    const renderedUIDs = [...sections.favorites, ...sections.related, ...sections.recent, ...sections.other].map(({ uid }) => uid);

    assert.deepEqual(renderedUIDs, ["favorite", "related", "recent", "other"]);
    assert.equal(new Set(renderedUIDs).size, renderedUIDs.length);
});

test("compact is the safe default and preferences are isolated per user", () => {
    assert.equal(parseProjectListView(undefined), "compact");
    assert.equal(parseProjectListView("unexpected"), "compact");
    assert.equal(parseProjectListView("cards"), "cards");
    assert.notEqual(projectListViewStorageKey("user-a"), projectListViewStorageKey("user-b"));
});

test("quick switcher uses the conventional unmodified command shortcut", () => {
    assert.equal(isProjectQuickSwitcherShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }), true);
    assert.equal(isProjectQuickSwitcherShortcut({ key: "K", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }), true);
    assert.equal(isProjectQuickSwitcherShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }), false);
    assert.equal(isProjectQuickSwitcherShortcut({ key: "p", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }), false);
});

test("quick switcher shows the shortcut for the active platform", () => {
    assert.equal(projectQuickSwitcherShortcutLabel("MacIntel"), "⌘K");
    assert.equal(projectQuickSwitcherShortcutLabel("iPhone"), "⌘K");
    assert.equal(projectQuickSwitcherShortcutLabel("Win32"), "Ctrl K");
    assert.equal(projectQuickSwitcherShortcutLabel("Linux x86_64"), "Ctrl K");
});

test("recent work excludes projects without actual activity and preserves chronology", () => {
    const sections = buildProjectDiscoverySections([
        project("viewed"),
        project("older-busy", { last_activity_at: new Date("2026-09-01T00:00:00Z") }),
        project("newer", { last_activity_at: new Date("2026-09-02T00:00:00Z") }),
    ]);
    assert.deepEqual(
        sections.recent.map(({ uid }) => uid),
        ["newer", "older-busy"]
    );
    assert.equal(sections.all.length, 3);
});

test("dashboard search reuses command fuzzy ranking without mutating inputs", () => {
    const projects = [project("Langboard"), project("Unrelated"), project("Langboard Notes")];
    assert.deepEqual(
        searchProjects(projects, "lngbrd").map(({ uid }) => uid),
        ["Langboard", "Langboard Notes"]
    );
    assert.equal(searchProjects(projects, "unmatched").length, 0);
    assert.equal(searchProjects(projects, "  ").length, 3);
    assert.deepEqual(
        projects.map(({ uid }) => uid),
        ["Langboard", "Unrelated", "Langboard Notes"]
    );
});

test("search assigns one representative group without limiting related results", () => {
    const items = [
        project("overlap", { starred: true, related_to_current_user: true }),
        ...Array.from({ length: 9 }, (_, i) => project(`related-${i}`, { related_to_current_user: true })),
        project("other"),
    ];
    const sections = buildProjectSearchSections([...items, items[0]]);
    assert.equal(sections.favorites.length, 1);
    assert.equal(sections.related.length, 9);
    assert.equal(sections.other.length, 1);
    assert.equal(
        new Set(
            Object.values(sections)
                .flat()
                .map((item) => item.uid)
        ).size,
        11
    );
});

test("discovery combines authoritative filters and sorts activity separately from viewing", () => {
    const items = [
        {
            ...project("unread", { starred: true, related_to_current_user: true }),
            board_has_unread_change: true,
            last_viewed_at: new Date("2026-10-19"),
            last_activity_at: new Date("2026-10-01"),
        },
        { ...project("active"), board_has_unread_change: false, last_viewed_at: new Date("2026-10-01"), last_activity_at: new Date("2026-10-19") },
        { ...project("unknown"), last_viewed_at: new Date("2026-10-19"), last_activity_at: null },
    ];
    assert.deepEqual(
        selectDiscoveryProjects(items, "", ["unread", "related", "favorites", "unfinished"], "default", new Set(["unread"])).map((p) => p.uid),
        ["unread"]
    );
    assert.deepEqual(
        selectDiscoveryProjects(items, "", [], "activity").map((p) => p.uid),
        ["unread", "active", "unknown"]
    );
    assert.equal(selectDiscoveryProjects(items, "", [], "viewed")[0].uid, "unknown");
    assert.equal(selectDiscoveryProjects(items, "", [], "unread")[0].uid, "unread");
    assert.equal(selectDiscoveryProjects(items, "", ["unread"], "default").length, 1);
    assert.equal(searchProjects([items[0], items[0]], "unread").length, 1);
});

test("dashboard name and activity directions keep favorites pinned and ties stable", () => {
    const items = [
        project("fav", { title: "한글 Project 99", starred: true }),
        project("late", { title: "Project 10", last_activity_at: new Date("2026-11-24") }),
        project("first", { title: "project 2", last_activity_at: new Date("2026-10-01") }),
        project("tie", { title: "Project 2", last_activity_at: new Date("2026-10-01") }),
        project("unknown", { title: "Project 1", last_activity_at: null }),
    ];
    const ordered = (sort: "activity" | "activity-oldest" | "name" | "name-desc", query = "") =>
        selectDiscoveryProjects(items, query, [], sort, new Set(), "ko-KR").map((item) => item.uid);
    assert.deepEqual(ordered("activity"), ["fav", "late", "first", "tie", "unknown"]);
    assert.deepEqual(ordered("activity-oldest"), ["fav", "first", "tie", "late", "unknown"]);
    assert.deepEqual(ordered("name"), ["fav", "unknown", "first", "tie", "late"]);
    assert.deepEqual(ordered("name-desc", "Project"), ["fav", "late", "first", "tie", "unknown"]);
    assert.equal(parseProjectDiscoverySort("activity-oldest"), "activity-oldest");
    assert.equal(parseProjectDiscoverySort("name-desc"), "name-desc");
    assert.equal(parseProjectDiscoverySort("invalid"), "default");
    assert.notEqual(projectDiscoverySortStorageKey("a"), projectDiscoverySortStorageKey("b"));
});
