import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { client } from './session.js';

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'Unexpected error';

export const words = (name: string): string => name.toLowerCase().replaceAll('_', ' ');

/** Runs what the user asked for, once at a time, and shows why it failed. */
export function useAction() {
  const isBusy = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  return {
    problem: problem !== null && (
      <p class="problem" role="alert">
        {problem}
      </p>
    ),
    act: async (work: () => Promise<unknown>): Promise<void> => {
      // The buttons stay enabled, because a disabled one loses the focus of the keyboard.
      if (isBusy.current) return;
      isBusy.current = true;
      setProblem(null);
      try {
        await work();
      } catch (error) {
        setProblem(messageOf(error));
      } finally {
        isBusy.current = false;
      }
    },
  };
}

/** A form that sends its fields to `onSend`. */
export function Form({
  title,
  children,
  onSend,
}: {
  readonly title: string;
  readonly children: ComponentChildren;
  readonly onSend: (value: (name: string) => string, button: string) => Promise<unknown>;
}): JSX.Element {
  const { act, problem } = useAction();
  return (
    <form
      class="panel"
      aria-label={title}
      onSubmit={(event) => {
        event.preventDefault();
        const { submitter } = event as SubmitEvent;
        const data = new FormData(event.currentTarget);
        const value = (name: string): string => {
          const field = data.get(name);
          return typeof field === 'string' ? field.trim() : '';
        };
        void act(async () =>
          onSend(value, submitter instanceof HTMLButtonElement ? submitter.value : ''),
        );
      }}
    >
      <h2>{title}</h2>
      {children}
      {problem}
    </form>
  );
}

export const Choice = ({
  name,
  value,
  children,
  checked = false,
}: {
  readonly name: string;
  readonly value: string;
  readonly children: ComponentChildren;
  readonly checked?: boolean;
}): JSX.Element => (
  <label class="choice">
    <input type="radio" name={name} value={value} defaultChecked={checked} />
    <span>{children}</span>
  </label>
);

/** Text that is loaded when somebody opens it. */
export function Lazy({
  summary,
  load,
  render = (text) => <pre tabIndex={0}>{text}</pre>,
}: {
  readonly summary: ComponentChildren;
  readonly load: () => Promise<string>;
  readonly render?: (text: string) => JSX.Element;
}): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const { act, problem } = useAction();
  useEffect(() => {
    if (isOpen && text === null) void act(async () => setText(await load()));
  }, [isOpen]);
  return (
    <details
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>{summary}</summary>
      {problem}
      {isOpen && text !== null && render(text)}
    </details>
  );
}

export const Log = ({
  job,
  sha256,
  name,
}: {
  readonly job: string;
  readonly sha256: string;
  readonly name: string;
}): JSX.Element => <Lazy summary={name} load={() => client.log(job, sha256)} />;
