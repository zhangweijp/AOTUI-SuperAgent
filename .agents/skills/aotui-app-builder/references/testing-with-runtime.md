# Testing an App with `@aotui/runtime`

Use `@aotui/runtime` in **tests and Host harnesses only** — never import it from App source code. Always test against the matching built `@aotui/sdk` and `@aotui/runtime` packages; matching version strings alone do not guarantee compatibility.

## 1. Minimal Runtime Verification Harness

```js
import { createRuntime, readAppManifest } from '@aotui/runtime';

const installationId = 'notes';
const { metadata, modulePath } = await readAppManifest(appDir);
const runtime = createRuntime();

try {
  const desktop = await runtime.createDesktop();
  desktop.registerApp({ installationId, name: metadata.app_name, modulePath, config: { folder: testDir } });
  const app = await desktop.openApp(installationId);

  const turn = desktop.beginTurn();
  try {
    const observed = await turn.observe([app]);
    if (observed.status === 'rejected') throw new Error(observed.issue.message);
    const first = observed.apps[0];
    if (first.status !== 'observed') throw new Error(first.issue.message);

    const { views, tools, refs } = first.observation;
    const notesView = views.find(v => v.id === 'notes');
    const openTool = tools.find(t => t.name === 'open_note');
    if (!notesView || !openTool) throw new Error('Expected notes View and open_note Tool.');

    const adopted = turn.adopt({
      turn,
      apps: [{
        appId: app.appId,
        instanceId: app.instanceId,
        views: views.map(v => ({ viewId: v.id, toolIds: v.toolIds })),
        refs: refs.map(r => ({ viewId: r.viewId, refId: r.id })),
        closeViewIds: views.filter(v => v.canClose).map(v => v.id),
      }],
    });
    if (adopted.status === 'rejected') throw new Error(adopted.issue.message);

    // Invoke with refSlots:
    const opened = await turn.invoke({
      kind: 'tool',
      appId: app.appId,
      toolId: openTool.id,
      viewId: notesView.id,
      invocationId: 'open-1',
      args: { note: `${app.appId}.${notesView.id}.items[0]` },
      refSlots: ['note'],
    });
    if (opened.status !== 'completed' || !opened.result.success) throw new Error(JSON.stringify(opened));

    // Preview updated Views and verify progressive disclosure:
    const afterOpen = await app.preview();
    if (afterOpen.status !== 'previewed') throw new Error(afterOpen.issue.message);
    const detailView = afterOpen.views.find(v => v.type === 'NoteDetail');
    if (!detailView) throw new Error('Expected NoteDetail View to open.');

    // Verify onClose via closeView on a Turn that observed & adopted detailView:
    // await turn2.invoke({ kind: 'closeView', appId: app.appId, viewId: detailView.id, invocationId: 'close-1' });
  } finally {
    turn.release();
  }
} finally {
  const close = await runtime.beginClose().completion;
  if (!close.ok || !close.resourcesReleased) throw new Error(JSON.stringify(close));
}
```

## 2. Verification Matrix

Check every behavior below before shipping an App:

1. **Progressive disclosure & View activation**: first/last matching View opening enables/disables its ViewType tools; multiple instances share one Tool descriptor and route accurately by `viewId`.
2. **`enabled()` + stale-Turn live re-check**:
   - Frame with `enabled: () => false` omits the tool from `view.toolIds`.
   - A call from an earlier Turn that observed `enabled: true` on the same `viewInstanceId` reaches `execute()` and is safely rejected by live business checks (`{ success: false, ... }`), whereas a call after the View closes/reopens is rejected by Core (`VIEW_INSTANCE_REVOKED`).
3. **`onClose` & View disappearance**:
   - `closeView` triggers `onClose.execute`, omits the View from the next Frame, and the next `preview()` / `observe()` confirms the View body is absent.
   - Intentional supersession/deletion (e.g., a new search replaces old candidates; semantic delete removes the target) exits cleanly, whereas ordinary mutations keep the View open and truncated/external failure states remain explicitly indicated.
   - Next workflow steps still have all required IDs/facts after the View disappears.
4. **`Ref` & `refSlots` edge cases**:
   - Valid single item, ordered list, duplicates, and whole-collection selections.
   - Invalid addresses, overlapping `refSlots`, omitted optional fields, and live business membership checks (e.g., item deleted or moved since the Turn snapshot).
5. **Failure & capacity resilience**:
   - Failed `publish()` keeps prior opening identities intact.
   - `SNAPSHOT_CAPACITY` recovery preserves valid state, and a durable write followed by a failed `publish()` still reports `{ success: true, data: { projection: 'failed', ... } }`.
6. **Lifecycle & shutdown**:
   - `runtime.beginClose().completion` settles with `ok: true` and `resourcesReleased: true`, with background timers/processes/DB handles cleanly closed.
