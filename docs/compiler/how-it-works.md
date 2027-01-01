# From a click to a DOM update

Why does clicking **Add two** change the count twice but update the page
only once? Follow a counter through the compiler, then see what runs in
the browser.

- [Run the example](#run-the-example)
- [Read the compiler output](#read-the-compiler-output)
- [Follow a click](#follow-a-click)
- [Track a change of type](#track-a-change-of-type)
- [Share state across components](#share-state-across-components)
- [Debug an update](#debug-an-update)

## Run the example

[Build the compiler](README.md#build-and-verify), then save this as
`Trace.weiv` in the repository root.

```html
<template>
  <button @click="addTwo">Add two</button>
  <p>Count: {{ count }}</p>
</template>

<script lang="ts">
  type Props = {};
  export let props: Props;
  let count = 0;

  function addTwo() {
    count++;
    count++;
  }
</script>
```

### What does `count` refer to?

- A **binding** connects a use of `count` to its declaration, `let count = 0`.
- A **cell** holds that binding’s current value and keeps its subscriptions.
- The **value** starts at zero and changes each time the handler increments it.

Mount the same component twice. Both instances run the same code, but each
has its own cell.

```text
                         compiled once
                     binding for count
                       /            \
                mount A              mount B
              cell A = 2           cell B = 0
                  |                    |
              text "2"             text "0"
```

If a function parameter also happens to be named `count`, it introduces a
different binding. Rewriting every occurrence of the word would break that
function. The compiler must resolve each reference before rewriting it.

## Read the compiler output

Run these commands from the repository root. Each shows a different stage
of the same compilation.

```sh
cyna-out/bin/weiv emit ast Trace.weiv
cyna-out/bin/weiv emit sir Trace.weiv
cyna-out/bin/weiv emit lir Trace.weiv
cyna-out/bin/weiv emit render-tree Trace.weiv
cyna-out/bin/weiv emit invalidation-graph Trace.weiv
cyna-out/bin/weiv emit js Trace.weiv
```

### Pipeline at a glance

```mermaid
flowchart TD
  S[Source file] --> F[Split template, script and style]
  F --> A[Parse and normalize template]
  F --> R[Analyze script in Rust]
  A --> B[Resolve names and component references]
  R --> B
  B --> L[Lower template into LIR]
  L --> U[Assemble ComponentUnit]
  U --> T[Build browser render tree and dependencies]
  T --> C[Select managed bindings and subscriptions]
  C --> J[Rewrite script and template evaluators]
  T --> D[Generate DOM operations]
  J --> M[JavaScript module]
  D --> M
```

### 1. Read the source

[`compile.cy`](../../src/compiler/compile.cy) runs the stages in `compile_report`. The
single-file component (SFC) parser finds section boundaries. A **span**
records where something came from so a diagnostic can point back to it.
The template parser builds an **abstract syntax tree** (AST), which records
the shape of the markup. For the button, `emit ast` shows
`directive on:click="addTwo"`. Normalization prepares that syntax for
binding. The script still has its own source text.

### 2. Resolve names

Cyna calls the Rust script backend through [`script_backend.cy`](../../src/ffi/script_backend.cy).
The compiler decodes the result as `ScriptFacts`. Template binding uses
those facts, local names and component manifests to resolve expressions.
A **manifest** describes a component contract available to the caller,
including its slots.

`emit sir` shows the **semantic intermediate representation**, a view of
`ScriptFacts` and `TemplateBindings`. Here are three rows from the example.

```text
Props kind=type_only visible=false callable=false
count kind=mutable visible=true callable=false
addTwo kind=function visible=true callable=true
```

The type name disappears from runtime code. The interpolation reads
`count` and the click handler can call `addTwo`. A binding can be visible
without needing a subscription.

### 3. Plan rendering

**Lowering** translates one representation into a more concrete one.
The **lower intermediate representation** (LIR) describes operations such
as `event click -> addTwo` and `interpolation count` before the browser
backend assigns DOM references. The compiler collects the results into a
`ComponentUnit`. The browser backend builds a **render tree** from it.
A `BrowserComponent` carries that tree and the facts used by the emitters.

```text
element ref=0 <button> attrs=0 binds=0 events=1
  text Add two
element ref=2 <p> attrs=0 binds=0 events=0
  text Count:
  interpolation ref=1 expr=count
```

A **ref** indexes a stored node in the mounted instance. A **region**
identifies work the generated updater can run, such as reevaluating one
text interpolation. A **dependency** is an input that can make that work
necessary. The **invalidation graph** maps changes to affected regions.

```text
regions
  #1 text ref=1 expr=count eval=direct deps=[count]
runtime-regions
  #1 text ref=1 deps=[count] tracked_paths=[]
```

Region 1 updates the node in `refs[1]`. The two numbers happen to match in this example.
Use the region ID to find the update function and the ref to find its DOM
target. A tracked path can describe a narrower dependency such as a
property read. This counter only needs the binding key `count`.

### 4. Generate JavaScript

`CellSelection` records which bindings to manage and which changes to
watch. The browser emitter passes the selected names, script and template
functions to Rust for rewriting. An **evaluator** is a generated function
that runs a template expression in the right lexical scope. Rewriting it
together with the script keeps both sides reading the same value.

Look for these lines in the output of `emit js`. The comments show where each excerpt runs.

```js
// Setup and the original handler
let count = __weiv_createCell(0);
function addTwo() {
  __weiv_cellAssignmentTarget(() => count).value++;
  __weiv_cellAssignmentTarget(() => count).value++;
}

// Inside the interpolation evaluator
return count.value;

// When the instance subscribes
__weiv_cellScope.watch(count, "count");
```

The assignment helper gives JavaScript a property with a getter and a
setter. JavaScript performs the increment, including the usual postfix
return value. The callback delays reading the binding until the operation
needs it. This matters for assignment order and declarations that have
yet to initialize.

## Follow a click

| When | Cell value | Text on the page |
| --- | --- | --- |
| After mounting | 0 | Count: 0 |
| After the first `count++` | 1 | Count: 0 |
| After the second `count++` | 2 | Count: 0 |
| After the queued update | 2 | Count: 2 |

The generated **evaluation scope** (`__weiv_scope`) supplies values and
evaluators to rendering code. A **cell scope** (`__weiv_cellScope`) owns
subscriptions, a set of changed keys and one scheduled job for the instance.

A **dirty** key means a dependency changed and its consumers need checking.

```mermaid
sequenceDiagram
  participant H as Click handler
  participant C as Cell
  participant S as Scheduler
  participant I as Component scope
  participant D as Text node
  H->>C: Increment to 1
  C->>S: Queue notification
  H->>C: Increment to 2
  Note over C,D: Cell holds 2, DOM still shows 0
  S->>I: Deliver change in a microtask
  I->>S: Queue the instance job
  S->>I: Run job with dirty key count
  I->>D: Compare and write 2
```

A **microtask** runs after the current synchronous JavaScript finishes.
One **wave** of the scheduler captures pending notifications, delivers
them, then runs queued jobs. Multiple changed keys can feed one instance
job. Writes made by listeners during delivery enter a later wave.

The generated guard chooses which update to run.

```js
if (dirtySet.has("count") || dirtyRegionSet.has(1)) {
  updateRegion_text_1(instance, scope, refs);
}
```

The updater converts the result to text and compares it with
`refs[1].data` before writing. Try replacing the second increment with
`count--`. The final value is zero, so the text comparison avoids a DOM
write even if the region runs.

When the instance is destroyed, the generated cleanup disposes the cell
scope. Disposal cancels the owner job, removes subscriptions and clears
dirty keys. Other instances keep their own subscriptions.

## Track a change of type

The compiler emits one `createCell` call. Runtime storage follows the
actual value, including later assignments. An **observable** tracks writes
to an object graph. A **proxy** intercepts operations on supported mutable
objects so a nested write can notify subscribers.

| Operation | What happens inside the same cell |
| --- | --- |
| Start with `null` | Store the primitive directly. Allocate listener storage when watched. |
| Assign `{ name: "Mira" }` | Connect the cell to the observable graph. Keep its existing subscribers. |
| Change `name` through the tracked object | Propagate the property change through graph links to watching roots. |
| Assign `null` again | Detach the old value. A standalone cell can release graph storage after pending paths are captured. |

If a cell is embedded in another observable, parent links can keep it in
the graph. Replacing a value also leaves any independent references to the
old object pointing at that object.

## Share state across components

For a project build, `weiv compile App.weiv` follows imports and re-exports.
The project selects managed declarations at their defining module. A
generated **companion module** holds the publisher for that module.
The original JavaScript export remains a live binding.

```text
state.ts writes count -> publisher updates getCell("count")
                           |                         |
                       scope A                   scope B
                           |                         |
                       region A                  region B
```

A consumer in an cycle of imports can subscribe before the first publication.
`getCell` creates a placeholder and `publish` updates it in place. Replacing
the placeholder would leave earlier subscribers watching the wrong cell. Destroying one consumer
removes its subscription while the shared value remains available.

## Debug an update

Start with the first stage where the output differs from what you expected.

| Symptom | Check first | Source |
| --- | --- | --- |
| Missing directive or wrong span | AST and normalization | [`parse.cy`](../../src/compiler/parser/sfc/parse.cy), [`parse.cy`](../../src/compiler/parser/template/parse.cy), [`normalize.cy`](../../src/compiler/parser/template/normalize.cy) |
| Wrong name or visibility | SIR and lexical context | [`decode_script_facts.cy`](../../src/compiler/sema/decode_script_facts.cy), [`bind_template.cy`](../../src/compiler/sema/bind_template.cy), [`bind_expression.cy`](../../src/compiler/sema/bind_expression.cy) |
| Incorrect event or interpolation | LIR and evaluator inputs | [`lower_template.cy`](../../src/compiler/lower/lower_template.cy), [`build_template_functions.cy`](../../src/compiler/lower/build_template_functions.cy) |
| Wrong node or missing dependency | Render tree and invalidation graph | [`lower.cy`](../../src/compiler/backend/browser/render_tree/lower.cy), [`invalidation_graph.cy`](../../src/compiler/inspect/invalidation_graph.cy) |
| Missing local watch | Selection and setup output | [`select_local_state.cy`](../../src/compiler/backend/browser/emit/select_local_state.cy), [`emit_setup.cy`](../../src/compiler/backend/browser/emit/js_module/emit_setup.cy) |
| Missing shared update | Module ownership and publisher wiring | [`module_graph.cy`](../../src/compiler/project/module_graph.cy), [`select_managed_state.cy`](../../src/compiler/project/select_managed_state.cy), [`build_project.cy`](../../src/compiler/project/build_project.cy) |
| Incorrect generated assignment | Compare original and emitted JS | [`libs/parser-backend/src/cells.rs`](../../libs/parser-backend/src/cells.rs), [`libs/parser-backend/src/module_cells.rs`](../../libs/parser-backend/src/module_cells.rs) |
| Correct JS but stale DOM | Watch keys, graph links, queued jobs and disposal | [`packages/weiv/src/runtime/cell.ts`](../../packages/weiv/src/runtime/cell.ts), [`observable.ts`](../../packages/weiv/src/runtime/observable.ts), [`reactive-core.ts`](../../packages/weiv/src/runtime/reactive-core.ts) |

Run `bun test test/runtime test/component` for live behavior. For the Rust
rewrites run `cargo test --release --locked --manifest-path libs/parser-backend/Cargo.toml`.
The package tests [`test/package/module-cells.test.mjs`](../../test/package/module-cells.test.mjs) and
[`test/package/default-reactivity.test.mjs`](../../test/package/default-reactivity.test.mjs) exercise shared state across
module and bundler boundaries.
