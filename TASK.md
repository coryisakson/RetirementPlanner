# TASK: final polish — Start-here copy and Plans menu/footer

Branch `cc/ux-final-polish`. Headless; record assumptions in commit messages. Scope fence: `web/src` and `docs/` only. No push/deploy. Synthetic data only.
The review is summarized here; verify against code.
1. web/src/StartHere.tsx: step 2 reads as a run-on. Make it a bold-led sentence with the link inside, matching steps 1 and 3: "Read the headline numbers. Net to heirs, lifetime tax and whether the plan is funded (Overview)." (no mention of ending balance). Make the "Start here" heading an h2. Inline link buttons in prose inherit the surrounding font size. Update tests and docs/USER_GUIDE.md if quoted.
2. web/src/PlansPage.tsx row "More" menu: popover anchored to the button (equal-width items) so the row does not grow; closes on Esc, outside click and after an action; keyboard usable. It must NOT be clipped by the table's overflow wrapper (use position: fixed from the button rect, as Sidebar.tsx's flyout does, or equivalent) and must not go off-screen at 778px or near the bottom of the viewport. Duplicate's inline name form must still work. Delete stays confirmed.
3. Footer (App.tsx, ChatNotice.tsx): no orphan "·" separator when the toggles wrap at 1280/778. Keep the chat explanation accessible.
Gates: `make check` exit 0 (never pipe through tail/head); never weaken assertions; base CSS before @media; no new hex colours. Remember the global button min-height when sizing small controls.
One commit per item. Clean tree. Short report.
