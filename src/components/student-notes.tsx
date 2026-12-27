"use client";

import { useEffect, useRef, useState } from "react";

import { Avatar } from "@/components/avatar";
import { Select, type SelectOption } from "@/components/select";
import { Button, buttonClasses } from "@/components/ui/button";
import { ConfirmInline } from "@/components/ui/confirm-inline";
import { GrowingField } from "@/components/ui/field";
import { Popover } from "@/components/ui/popover";
import { SaveState, useSaveState } from "@/components/ui/save-state";
import { SubmitButton } from "@/components/ui/submit-button";
import {
  addStudentNote,
  deleteStudentNote,
  editStudentNote,
} from "@/lib/actions/student-notes";
import { MAX_STUDENT_NOTE } from "@/lib/student-notes";

/**
 * The Notes button on a student's page, and the thread it opens.
 *
 * Asked for by the program admins on 11 December 2026, with a screenshot of
 * the comments on a cell of the tracking sheet: a button beside Allocate time
 * that shows what the admins have written about this student (a payment, a
 * penalty), each with who wrote it and when.
 *
 * So it reads as a comment thread does: a face, a name, the time, the words;
 * the oldest at the top and the box to add one at the foot, with the list
 * opened at its latest note. A panel on the button and not a section of the
 * page, because the page is the student's hours and this is the staff's own
 * record of them: there when it is wanted, and never on screen while a mentor
 * is looking over a shoulder.
 *
 * The page decides who gets the button at all (a reader who manages the
 * student) and what each note allows; `actions/student-notes.ts` asks again.
 */

export type StudentNoteView = {
  id: string;
  body: string;
  /** "Today, 14:51", and the full stamp for the hover. */
  when: string;
  whenFull: string;
  edited: boolean;
  /** Null for a writer whose account is gone. */
  author: {
    id: string;
    name: string | null;
    email: string;
    avatarUpdatedAt: Date | null;
  } | null;
  /** The program's name, only when the reader's notes are about more than one. */
  program: string | null;
  canEdit: boolean;
  canDelete: boolean;
};

export function StudentNotes({
  studentProfileId,
  notes,
  programs,
}: {
  studentProfileId: string;
  notes: StudentNoteView[];
  /**
   * The programs this reader may write a note in: the student's enrollments
   * narrowed to the ones the reader administers. Asked when there is more than
   * one, posted silently when there is one, and with none the thread is only
   * read.
   */
  programs: SelectOption[];
}) {
  return (
    <Popover
      label="Notes"
      contents="fields"
      origin="end"
      width="xl"
      // A secondary button, the grey fill beside the page's one blue action.
      triggerClassName={buttonClasses("secondary", "md")}
      trigger={
        <>
          Notes
          {notes.length > 0 && (
            <span className="font-normal tabular-nums text-muted-fg">{notes.length}</span>
          )}
        </>
      }
    >
      <Thread studentProfileId={studentProfileId} notes={notes} programs={programs} />
    </Popover>
  );
}

/** The open panel. Its own component so the list is measured when it mounts. */
function Thread({
  studentProfileId,
  notes,
  programs,
}: {
  studentProfileId: string;
  notes: StudentNoteView[];
  programs: SelectOption[];
}) {
  // Opened at the latest note, and kept there when one is added: the foot of
  // the list is where the newest words are and where the box to answer is.
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [notes.length]);

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-ink">Notes</h3>
        <p className="text-xs text-muted-fg">
          For program staff. Students and mentors never see these.
        </p>
      </div>

      {notes.length === 0 ? (
        <p className="text-sm text-muted-fg">No notes about this student yet.</p>
      ) : (
        // The one scroll pane, so the box below stays in reach under a long
        // thread. Bounded by the screen as well as by a size: the panel
        // around it is capped to the room the viewport has.
        <ul
          ref={list}
          className="-mx-3 max-h-[min(22rem,45dvh)] divide-y divide-line overflow-y-auto overscroll-contain border-y border-line px-3"
        >
          {notes.map((note) => (
            <NoteRow key={note.id} note={note} />
          ))}
        </ul>
      )}

      {programs.length > 0 && (
        <AddNote studentProfileId={studentProfileId} programs={programs} />
      )}
    </div>
  );
}

function NoteRow({ note }: { note: StudentNoteView }) {
  const name = note.author ? (note.author.name ?? note.author.email) : "Deleted account";
  const [editing, setEditing] = useState(false);
  const [editState, editAction, editSave] = useSaveState(editStudentNote);
  const [, deleteAction, deleteSave] = useSaveState(deleteStudentNote);
  // Back to the words once they are saved; a refusal keeps the box open.
  // Adjusted during render and not in an effect, as `AddNote` below does.
  const [seen, setSeen] = useState(editState);
  if (editState !== seen) {
    setSeen(editState);
    if (editState?.ok) setEditing(false);
  }

  return (
    <li className="flex items-start gap-2.5 py-2.5">
      {note.author ? (
        <Avatar person={note.author} className="mt-0.5 h-8 w-8 text-caption" />
      ) : (
        <span aria-hidden="true" className="initials mt-0.5 h-8 w-8 shrink-0 rounded-full bg-fill" />
      )}
      <div className="min-w-0 flex-1">
        <p className="min-w-0 truncate text-sm font-semibold text-ink">{name}</p>
        <p className="text-xs tabular-nums text-muted-fg" title={note.whenFull}>
          {note.when}
          {note.edited && " · edited"}
          {note.program && ` · ${note.program}`}
        </p>

        {editing ? (
          // In place of the words, as a comment is edited where it stands. A
          // menu on the row would be a panel opened from inside this panel,
          // and Escape there closes both.
          <form
            action={editAction}
            className="mt-1.5 space-y-2"
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              // Claimed, so the panel around it stays open: Escape here means
              // "leave my note as it was", not "close the notes".
              event.preventDefault();
              setEditing(false);
            }}
          >
            <input type="hidden" name="noteId" value={note.id} />
            <GrowingField
              name="body"
              aria-label="Note"
              required
              autoFocus
              maxLength={MAX_STUDENT_NOTE}
              defaultValue={note.body}
              onKeyDown={sendOnModEnter}
            />
            <div className="flex items-center gap-2">
              <SubmitButton size="sm" pendingText="Saving…">
                Save
              </SubmitButton>
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
            <SaveState state={editSave} />
          </form>
        ) : (
          <>
            <p className="mt-1 whitespace-pre-wrap text-sm text-ink [overflow-wrap:anywhere]">
              {note.body}
            </p>
            {(note.canEdit || note.canDelete) && (
              // Under the words they act on, for the one reader they are for:
              // a note's writer, or a platform admin with Delete alone.
              <div className="flex flex-wrap items-center gap-x-4">
                {note.canEdit && (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    // The quiet step `ConfirmInline` draws beside it, in ink.
                    className="inline-flex min-h-11 items-center rounded-lg text-xs font-medium text-ink transition-colors hover:underline sm:min-h-10"
                  >
                    Edit
                  </button>
                )}
                {note.canDelete && (
                  <ConfirmInline
                    variant="quiet"
                    action={deleteAction}
                    values={{ noteId: note.id }}
                    pending={deleteSave.kind === "saving"}
                    label="Delete"
                    question="Deleted for every admin, for good."
                    confirmLabel="Yes, delete it"
                    cancelLabel="Keep it"
                    pendingLabel="Deleting…"
                  />
                )}
              </div>
            )}
            <SaveState state={deleteSave} />
          </>
        )}
      </div>
    </li>
  );
}

/**
 * The comment box's own shortcut: Ctrl or ⌘ with Enter sends it, and Enter
 * alone is a new line, since a note may run to a few.
 */
function sendOnModEnter(event: React.KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
}

function AddNote({
  studentProfileId,
  programs,
}: {
  studentProfileId: string;
  programs: SelectOption[];
}) {
  const [state, action, save] = useSaveState(addStudentNote);
  // A new form after each note that was added, so the box is empty for the
  // next one: `GrowingField` holds its own text, which a form reset does not
  // reach. A refusal keeps the form, and the words in it.
  // Adjusted during render and not in an effect, as `SetStudentTaskForm` does.
  const [seen, setSeen] = useState(state);
  const [round, setRound] = useState(0);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok) setRound((n) => n + 1);
  }

  return (
    <form key={round} action={action} className="space-y-2">
      <input type="hidden" name="studentProfileId" value={studentProfileId} />
      {programs.length === 1 && (
        <input type="hidden" name="programId" value={programs[0].value} />
      )}
      <GrowingField
        name="body"
        aria-label="Add a note"
        placeholder="Add a note"
        required
        maxLength={MAX_STUDENT_NOTE}
        onKeyDown={sendOnModEnter}
      />
      {programs.length > 1 && (
        <Select
          name="programId"
          ariaLabel="Program"
          options={programs}
          placeholder="Which program is this for?"
        />
      )}
      <SubmitButton size="sm" pendingText="Adding…">
        Add note
      </SubmitButton>
      <SaveState state={save} />
    </form>
  );
}
