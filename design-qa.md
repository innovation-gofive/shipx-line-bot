# Shiny design verification

19 December 2026 · Admin demo and LINE Flex previews

## Scope

The six selected mockups cover the Admin dashboard, case queue, group editor, orders, stock, and handoff messages. Compared the reference board with the local in-memory demo at desktop width and checked layout at 390 px. The demo contains synthetic companies and a demo banner. Its counts and timestamps differ from the examples.

## Findings and decisions

- Dashboard uses the shared left menu, blue welcome panel and Shiny illustration. The live configuration flags only confirm setup. The labels therefore say ตั้งค่าแล้ว and ยังไม่ตั้งค่า. The test panel remains available below the connection summary.
- The group and case pages use the same left navigation. The initial case search sat too close to the upper edge. Added padding and verified the case opened from the dashboard. Added separate headings for permissions and schedules, then verified the selected group's company ID and switches.
- On small screens the primary panels stack. Rechecked the dashboard and case page at 390 px with no page-wide horizontal overflow. The mobile navigation scrolls independently.
- Tested selecting a group and accepting a demo case. The test panel opened an order timeline and returned to the same order. Buttons for detail lists retain the scoped report snapshot. Monitor entry points now share counts for problems and orders needing review.
- The LINE preview approximates native Flex layout. Native font rendering and delivery still need confirmation on a real client after deployment. No production messages were sent.

final result: passed
