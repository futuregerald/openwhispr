import { useEffect, useRef, useCallback, type MutableRefObject } from "react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Placeholder from "@tiptap/extension-placeholder";
import { Markdown } from "tiptap-markdown";
import { TimestampDecorations } from "../../utils/timestampDecorationPlugin.js";
import { cn } from "../lib/utils";
import { nextEditorEmission } from "../../helpers/editorEmission";

interface RichTextEditorProps {
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  editorRef?: MutableRefObject<Editor | null>;
  decorateTimestamps?: boolean;
}

export function RichTextEditor({
  value,
  onChange,
  placeholder,
  className,
  disabled,
  editorRef,
  decorateTimestamps,
}: RichTextEditorProps) {
  const internalValueRef = useRef(value);
  const suppressUpdateRef = useRef(false);
  const loadedRef = useRef(value);
  const baselineRef = useRef<string | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        bulletList: { keepMarks: true },
        orderedList: { keepMarks: true },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({
        placeholder: placeholder || "",
        emptyEditorClass: "is-editor-empty",
      }),
      Markdown.configure({
        html: false,
        transformPastedText: true,
        transformCopiedText: true,
      }),
      ...(decorateTimestamps ? [TimestampDecorations] : []),
    ],
    content: value,
    editable: !disabled,
    onUpdate: ({ editor: ed }) => {
      if (suppressUpdateRef.current) return;

      const md = (ed.storage as any).markdown.getMarkdown() as string;
      const decision = nextEditorEmission({
        markdown: md,
        baseline: baselineRef.current ?? md,
        loaded: loadedRef.current,
        lastEmitted: internalValueRef.current,
      });
      internalValueRef.current = decision.value;
      if (decision.emit) onChange?.(decision.value);
    },
    editorProps: {
      attributes: {
        class: "rich-text-editor-content",
      },
    },
  });

  if (editor && baselineRef.current === null) {
    baselineRef.current = (editor.storage as any).markdown.getMarkdown() as string;
  }

  useEffect(() => {
    if (editorRef) editorRef.current = editor;
    return () => {
      if (editorRef) editorRef.current = null;
    };
  }, [editor, editorRef]);

  // Sync external value changes (e.g. dictation, programmatic updates)
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (value === internalValueRef.current) return;

    internalValueRef.current = value;
    loadedRef.current = value;
    suppressUpdateRef.current = true;

    try {
      const { from, to } = editor.state.selection;
      editor.chain().setMeta("addToHistory", false).setContent(value).run();

      // Restore cursor position within bounds
      const docSize = editor.state.doc.content.size;
      const safeFrom = Math.min(from, docSize);
      const safeTo = Math.min(to, docSize);
      editor.commands.setTextSelection({ from: safeFrom, to: safeTo });

      baselineRef.current = (editor.storage as any).markdown.getMarkdown() as string;
    } finally {
      suppressUpdateRef.current = false;
    }
  }, [value, editor]);

  // Sync editable state
  useEffect(() => {
    if (editor && !editor.isDestroyed) {
      editor.setEditable(!disabled, false);
    }
  }, [disabled, editor]);

  const handleClick = useCallback(() => {
    if (editor && !editor.isFocused && !disabled) {
      editor.commands.focus();
    }
  }, [editor, disabled]);

  return (
    <div className={cn("relative w-full h-full", className)} onClick={handleClick}>
      <EditorContent
        editor={editor}
        className={cn("h-full overflow-y-auto", disabled && "pointer-events-none opacity-70")}
      />
    </div>
  );
}
