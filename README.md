# Go Study Board (morz.go-study)

Interactive Go (weiqi/baduk) study board for [Morz](https://morz.app) — a native SDK plugin.

- **Replay `.sgf` records** in a full-width interactive board view: variation branches, setup stones, marks, comments.
- **Real rules engine**: liberties, captures, suicide prohibition, simple ko, passes, handicap (HA + AB).
- **Problem (solve) mode**: tsumego/joseki records (root with AB/AW setup stones) enter solve mode automatically — moves found in the answer tree follow that branch; misses are shown as trial stones only and never written to the record.
- **VW partial view**: SGF `VW` crops the board to the problem region.
- **Study tools**: click to add a move as a new variation (existing moves re-walk their branch instead of duplicating nodes), promote a branch to the main line, delete moves, edit setup stones (AB/AW), toggle triangle/circle/square/cross/letter marks (SGF `TR/CR/SQ/MA/LB`; marks win over move numbers).
- **Inline boards**: ` ```sgf ` and ` ```weiqi ` code blocks render a board inside notes; export is spoiler-safe — games show the final position, problems show only the initial shape.
- **Offline Chinese Go glossary**: 60+ terms across rules / fuseki / tesuji / life & death / endgame / principles, searchable in the side panel.
- **Commands**: new record, import SGF from clipboard, insert a board code block, open the glossary.
- Zero network requests, zero dependencies, all data inlined.

## Keyboard

| Key | Action |
|---|---|
| `←` / `→` | previous / next move |
| `↑` / `↓` | switch variation of the current branch |
| `Home` / `End` | first / last move |
| `Shift+←` / `Shift+→` | jump 10 moves (configurable) |
| `Ctrl/Cmd+S` | save the record back to the `.sgf` file |

## Permissions

`vault:read` / `vault:write` — read and save `.sgf` records; `views` — the board view; `workspace` — open files; `settings` — board preferences (coordinates, move numbers, wooden/dark board, fast-nav step).

## Install

Search **Go Study Board / 围棋研究台** in the Morz plugin market, or install from this repository (Release tag `v0.1.0`).

## Development

```bash
node tools/smoke-test.js   # pure-logic smoke tests (parser, engine, renderer, manifest)
```

License: MIT
