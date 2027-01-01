# How cells connect state to the DOM

A **cell** holds the current value of a variable and lets Weiv notify components
when that value changes. You write ordinary TypeScript. The compiler adds cells
for the bindings it needs to track.

## Follow one click

Save this component as `Counter.weiv`. Each click adds two to the displayed count.

```html
<template>
  <button @click="addTwo">Add two</button>
  <p>Count: {{ count }}</p>
</template>

<script lang="ts">
  let count = 0;

  function addTwo() {
    count++;
    count++;
  }
</script>
```

Why does the page go straight from **Count: 0** to **Count: 2**? The two writes
happen immediately, but Weiv waits until the handler finishes to update the page.

## What the compiler sees

The name `count` is a **binding**. The expression `{{ count }}` reads it.
The compiler records that dependency and generates code to update the part
of the page that displays the number. Weiv calls that part a **region**.

```text
Script                     Template
let count = 0              Count: {{ count }}
      │                               │
      ▼                               ▼
    Binding ────── read by ──────► Text region
    count                         in the paragraph
```

At mount time, each counter instance gets its own cell and a subscription
that connects changes to the generated update code. The button label is
static, so changing the count only needs to refresh the paragraph's text.

This simplified sketch shows how the generated code uses the cell. The
helper names are internal and can change between releases.

```js
const count = createCell(0);

function addTwo() {
  count.value++;
  count.value++;
}

function updateCount() {
  textNode.data = String(count.value);
}
```

## When the browser sees the change

![During the click, the cell changes from zero to one to two while the page still shows zero. In the next microtask, the page catches up to two.](./assets/cell-update.svg)

The first write marks `count` as **dirty**, meaning the displayed value may be
out of date. The second write changes the value again while the notification
is already pending. The **scheduler** collects this work and runs it in a
microtask, after the current JavaScript finishes. The update reads the latest
value from the cell.

If you read `count` at the end of `addTwo`, you get `2` on the first click.
If you read the paragraph at that same point, it still says `Count: 0`.
See [Runtime Scheduling](./runtime-scheduling.md) for how to wait for the DOM.

## What happens when a value changes type?

A cell keeps its subscriptions as its value changes. For example, a component
can display a selection, edit its name, then clear it.

```ts
let selected: { name: string } | null = null;

function select() {
  selected = { name: "Mira" };
}

function rename() {
  if (selected) selected.name = "Sam";
}

function clear() {
  selected = null;
}
```

With `{{ selected?.name ?? "Nobody" }}` in the template, run each action in
a separate click.

| Action | What Weiv tracks | Text after the update |
| --- | --- | --- |
| Mount | The cell holds `null` directly. | Nobody |
| Select | The cell holds a proxy that tracks writes to the record. | Mira |
| Rename | The proxy reports a change to `name`. | Sam |
| Clear | The cell drops its link to the old record. | Nobody |

A **proxy** is a JavaScript wrapper that lets Weiv observe property writes.
If another component still uses the record, it can keep receiving changes.
The cleared selection stays empty.

When a component is destroyed, Weiv cancels its queued update and removes
its subscriptions. Other components can keep using the same
[shared state](./shared-state.md).
