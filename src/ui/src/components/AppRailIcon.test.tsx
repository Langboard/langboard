import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import AppRailIcon from "./AppRailIcon";

const SHA = "a".repeat(64);
const installed = (store: { icon?: string; icon_dark?: string; rail_icon?: string }) => ({ kind: "manual" as const, sha256: SHA, store });

test("a package rail icon is a mask filled with the rail's text color", () => {
    const html = renderToStaticMarkup(
        <AppRailIcon appKey="example" name="Example" installation={installed({ icon: "panel/icon.svg", rail_icon: "panel/rail.svg" })} />
    );
    assert.match(html, /class="inline-block size-5 shrink-0 bg-current"/);
    assert.match(html, /mask-image:url\(&quot;[^"&]*\/apps\/packages\/example\/a{64}\/panel\/rail\.svg&quot;\)/);
    assert.doesNotMatch(html, /<img|panel\/icon\.svg/);
});

test("without a rail icon the store icon is shown and nothing is masked", () => {
    const html = renderToStaticMarkup(<AppRailIcon appKey="example" name="Example" installation={installed({ icon: "panel/icon.svg" })} />);
    assert.match(html, /<img/);
    assert.match(html, /panel\/icon\.svg/);
    assert.doesNotMatch(html, /mask-image/);
});

test("an app without package art gets a monogram, whoever it is", () => {
    for (const appKey of ["tweezer", "twizzer", "example"]) {
        const html = renderToStaticMarkup(<AppRailIcon appKey={appKey} name="Own name" />);
        assert.match(html, /border-current/);
        assert.match(html, />ON</);
    }
});

test("a rail icon outside the package is not addressed", () => {
    for (const rail_icon of ["https://evil.test/rail.svg", "panel/../secret.svg", 'panel/rail.svg" onload="x']) {
        const html = renderToStaticMarkup(<AppRailIcon appKey="example" name="Example" installation={installed({ rail_icon })} />);
        assert.doesNotMatch(html, /mask-image|evil|secret|onload/);
    }
});
