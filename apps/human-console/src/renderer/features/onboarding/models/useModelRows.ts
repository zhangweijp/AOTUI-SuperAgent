import { useRef, useState } from 'react';
import type { EditableModelRow, ModelRowFailureField } from './grouping';

export interface ModelRowsCheck {
  attempt: number;
  failing: readonly ReadonlySet<ModelRowFailureField>[];
}

const UNMARKED: ReadonlySet<ModelRowFailureField> = new Set();

interface RowState {
  key: number;
  expanded: boolean;
  marked: ReadonlySet<ModelRowFailureField>;
}

export interface ModelRowOrder {
  dragging: boolean;
  target: 'before' | 'after' | undefined;
  canDrop: boolean;
  onStart: () => void;
  onEnd: () => void;
  onOver: (half: 'before' | 'after') => void;
  onLeave: () => void;
  onDrop: (half: 'before' | 'after') => void;
}

function createRow(key: number, expanded = false): RowState {
  return { key, expanded, marked: UNMARKED };
}

function unnamed(model: EditableModelRow): boolean {
  return !model.id.trim();
}

export function shownFailures<Field extends ModelRowFailureField, Key>(
  marked: ReadonlySet<ModelRowFailureField>,
  failing: ReadonlyMap<Field, Key>,
): ReadonlyMap<Field, Key> {
  return new Map([...failing].filter(([field]) => marked.has(field)));
}

/**
 * Tracks stable row identities, fold/expand states, drag-and-drop ordering, and
 * refused-save error marks (ported from DeepSeek Harness `useModelRows`).
 */
export function useModelRows(
  models: readonly EditableModelRow[],
  onChange: (next: EditableModelRow[]) => void,
  disabled: boolean,
  check: ModelRowsCheck,
) {
  const nextKey = useRef(0);
  const [stored, setRows] = useState<RowState[]>(() => models.map((m) => createRow(nextKey.current++, unnamed(m))));
  const [dragged, setDragged] = useState<number>();
  const [target, setTarget] = useState<{ key: number; half: 'before' | 'after' }>();
  const [listOpen, setListOpen] = useState(true);
  const [attempt, setAttempt] = useState(check.attempt);

  const entries = models.map((model, index) => ({
    model,
    state: stored[index] ?? createRow(nextKey.current++, unnamed(model)),
  }));
  const rows = entries.map((entry) => entry.state);

  if (attempt !== check.attempt) {
    setAttempt(check.attempt);
    setRows(rows.map((row, index) => {
      const marked = check.failing[index] ?? UNMARKED;
      return marked.size === 0 ? { ...row, marked: UNMARKED } : { ...row, marked, expanded: true };
    }));
    if (check.failing.some((marked) => marked.size > 0)) {
      setListOpen(true);
    }
  } else if (stored.length !== models.length) {
    setRows(rows);
  }

  const endDrag = () => {
    setDragged(undefined);
    setTarget(undefined);
  };

  const move = (from: number, to: number) => {
    if (disabled || from === to || from < 0) return;
    const order = [...entries];
    const moved = order.splice(from, 1);
    order.splice(to, 0, ...moved);
    setRows(order.map((entry) => entry.state));
    onChange(order.map((entry) => entry.model));
  };

  return {
    rows: entries.map(({ model, state }, index) => ({
      ...state,
      model,
      order: {
        dragging: dragged === state.key,
        target: target?.key === state.key ? target.half : undefined,
        canDrop: !disabled && dragged !== undefined,
        onStart: () => setDragged(state.key),
        onEnd: endDrag,
        onOver: (half: 'before' | 'after') => {
          setTarget((current) =>
            current?.key === state.key && current.half === half ? current : { key: state.key, half },
          );
        },
        onLeave: () => {
          setTarget((current) => (current?.key === state.key ? undefined : current));
        },
        onDrop: (half: 'before' | 'after') => {
          const from = rows.findIndex((row) => row.key === dragged);
          const insertion = index + (half === 'after' ? 1 : 0);
          move(from, insertion > from ? insertion - 1 : insertion);
          endDrag();
        },
      } satisfies ModelRowOrder,
    })),
    listOpen,
    setListOpen,
    toggle: (index: number) => {
      setRows(rows.map((row, at) => (at === index ? { ...row, expanded: !row.expanded } : row)));
    },
    forget: (removed: ReadonlySet<number>) => {
      setRows(rows.filter((_row, index) => !removed.has(index)));
      endDrag();
    },
    reset: () => {
      setRows(models.map(() => createRow(nextKey.current++, false)));
      endDrag();
    },
  };
}
