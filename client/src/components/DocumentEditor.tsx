import { useState, useEffect, useRef } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-cursor';

import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Heading1,
  Heading2,
  List,
  ListOrdered,
  Undo,
  Redo,
  Lock,
  Check,
  Eye,
  Cloud,
  CloudOff,
  Star,
  FileText,
  Code,
  History,
  X,
  Link2,
  Globe,
  AlertCircle,
  ArrowLeft,
  HelpCircle,
  Minus,
  RemoveFormatting,
} from 'lucide-react';
import { API_BASE_URL, WS_BASE_URL, navigateToHash } from '../config';
import { useAuth } from '../context/authTypes';
import { tiptapJsonToMarkdown } from '../utils/markdownExport';
import { AccountPopover } from './AccountPopover';
import './DocumentEditor.css';

interface DocVersion {
  id: string;
  document_id: string;
  author_id: string | null;
  author_name: string;
  author_color: string;
  content: string;
  created_at: string;
}

interface Collaborator {
  clientId: number;
  name: string;
  color: string;
}

interface ResolvedDoc {
  docId: string | null;
  roomKey: string;
  title: string;
  viewToken: string;
  role: 'editor' | 'viewer';
  wsToken: string;
  ownerId?: string | null;
  ownerName?: string | null;
  ownerEmail?: string | null;
}

interface ActiveSession {
  docInfo: ResolvedDoc;
  ydoc: Y.Doc;
  provider: WebsocketProvider;
}

type MenuId = 'file' | 'edit' | 'view' | 'insert' | 'format' | 'help' | null;

const STARRED_STORAGE_KEY = 'collabdocs_starred_docs';

function loadStarredSet(): Set<string> {
  try {
    const raw = localStorage.getItem(STARRED_STORAGE_KEY);
    return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

export const DocumentEditor = ({ routeKey }: { routeKey: string }) => {
  const { authToken, isAuthReady } = useAuth();
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    const isViewerRoute = routeKey.startsWith('view-');
    if (!isViewerRoute && !isAuthReady) {
      return;
    }

    let cancelled = false;
    let createdYDoc: Y.Doc | null = null;
    let createdProvider: WebsocketProvider | null = null;

    const initSession = async () => {
      try {
        const headers: Record<string, string> = {};
        if (authToken) {
          headers.Authorization = `Bearer ${authToken}`;
        }

        let resolved: ResolvedDoc | null = null;
        const resolveRes = await fetch(
          `${API_BASE_URL}/api/documents/resolve/${encodeURIComponent(routeKey)}`,
          { headers }
        );

        if (resolveRes.ok) {
          resolved = (await resolveRes.json()) as ResolvedDoc;
        } else if (resolveRes.status === 404 && !isViewerRoute) {
          if (!authToken) {
            throw new Error('Sign in with a Collaborator Profile or Google Account to create new documents.');
          }
          const createRes = await fetch(`${API_BASE_URL}/api/documents`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              id: routeKey,
              title: 'Untitled document',
            }),
          });
          if (!createRes.ok) {
            const payload = (await createRes.json().catch(() => ({}))) as { error?: string };
            throw new Error(payload.error || 'Failed to create document');
          }
          const created = (await createRes.json()) as {
            id: string;
            title: string;
            view_token: string;
            roomKey: string;
            wsToken: string;
            owner_id?: string | null;
            owner_name?: string | null;
            owner_email?: string | null;
          };
          resolved = {
            docId: created.id,
            roomKey: created.roomKey,
            title: created.title,
            viewToken: created.view_token,
            role: 'editor',
            wsToken: created.wsToken,
            ownerId: created.owner_id,
            ownerName: created.owner_name,
            ownerEmail: created.owner_email,
          };
        } else {
          const payload = (await resolveRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || `Document unavailable (${resolveRes.status})`);
        }

        if (cancelled || !resolved) return;

        createdYDoc = new Y.Doc();
        createdProvider = new WebsocketProvider(WS_BASE_URL, resolved.roomKey, createdYDoc, {
          params: { token: resolved.wsToken },
          disableBc: resolved.role === 'viewer',
        });

        setLoadError(null);
        setSession({
          docInfo: resolved,
          ydoc: createdYDoc,
          provider: createdProvider,
        });
      } catch (err) {
        if (!cancelled) {
          setSession(null);
          setLoadError(err instanceof Error ? err.message : 'Unable to open document');
        }
      }
    };

    initSession();

    return () => {
      cancelled = true;
      createdProvider?.destroy();
      createdYDoc?.destroy();
    };
  }, [routeKey, authToken, isAuthReady, retryNonce]);

  if (loadError) {
    return (
      <div className="editor-state-screen">
        <div className="editor-state-card">
          <AlertCircle size={32} className="editor-state-error-icon" />
          <h2>Unable to open document</h2>
          <p>{loadError}</p>
          <div className="editor-state-actions">
            <button className="editor-state-btn secondary" onClick={() => navigateToHash('')}>
              <ArrowLeft size={15} />
              <span>Back to Home</span>
            </button>
            <button
              className="editor-state-btn primary"
              onClick={() => {
                setLoadError(null);
                setRetryNonce((n) => n + 1);
              }}
            >
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="editor-state-screen">
        <div className="editor-state-card">
          <div className="editor-spinner" />
          <p>Opening collaborative document...</p>
        </div>
      </div>
    );
  }

  return (
    <DocumentEditorCanvas
      key={`${session.docInfo.roomKey}-${session.docInfo.role}`}
      docInfo={session.docInfo}
      ydoc={session.ydoc}
      provider={session.provider}
    />
  );
};

interface CanvasProps {
  docInfo: ResolvedDoc;
  ydoc: Y.Doc;
  provider: WebsocketProvider;
}

const DocumentEditorCanvas = ({ docInfo, ydoc, provider }: CanvasProps) => {
  const { currentUser, authToken } = useAuth();
  const isEditor = docInfo.role === 'editor';

  const [docTitle, setDocTitle] = useState(docInfo.title);
  const [connectionStatus, setConnectionStatus] = useState<
    'connecting' | 'connected' | 'disconnected'
  >('connecting');
  const [activeUsers, setActiveUsers] = useState<Collaborator[]>([]);
  const [versions, setVersions] = useState<DocVersion[]>([]);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isSavingSnapshot, setIsSavingSnapshot] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [sharePermission, setSharePermission] = useState<'editor' | 'viewer'>(
    isEditor ? 'editor' : 'viewer'
  );
  const [shareCopied, setShareCopied] = useState(false);
  const [openMenu, setOpenMenu] = useState<MenuId>(null);
  const [showWordCount, setShowWordCount] = useState(true);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [isStarred, setIsStarred] = useState(() => loadStarredSet().has(docInfo.roomKey));
  const [, setEditorTick] = useState(0);

  const titleSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSavedTitleRef = useRef(docInfo.title);

  const editor = useEditor({
    editable: isEditor,
    extensions: [
      StarterKit.configure({ history: false }),
      Underline,
      Collaboration.configure({
        document: ydoc,
      }),
      CollaborationCursor.configure({
        provider,
        user: {
          name: currentUser.name,
          color: currentUser.color || '#2563eb',
        },
      }),
    ],
  });

  // Track Yjs WebSocket connection status
  useEffect(() => {
    const statusHandler = (event: {
      status: 'connecting' | 'connected' | 'disconnected';
    }) => {
      setConnectionStatus(event.status);
    };
    provider.on('status', statusHandler);
    return () => {
      provider.off('status', statusHandler);
    };
  }, [provider]);

  // Track live active collaborators with deduplication
  useEffect(() => {
    const updateAwareness = () => {
      const states = provider.awareness.getStates();
      const uniqueMap = new Map<string, Collaborator>();

      states.forEach((state, clientId) => {
        const userState = state.user as { name?: string; color?: string } | undefined;
        if (userState?.name) {
          uniqueMap.set(userState.name, {
            clientId,
            name: userState.name,
            color: userState.color || '#2563eb',
          });
        }
      });

      setActiveUsers(Array.from(uniqueMap.values()));
    };

    provider.awareness.on('change', updateAwareness);
    updateAwareness();

    const handleUnload = () => {
      provider.awareness.setLocalState(null);
    };
    window.addEventListener('beforeunload', handleUnload);

    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      provider.awareness.off('change', updateAwareness);
      provider.awareness.setLocalState(null);
    };
  }, [provider]);

  // Sync local awareness & CollaborationCursor when user profile changes
  useEffect(() => {
    provider.awareness.setLocalStateField('user', {
      name: currentUser.name,
      color: currentUser.color || '#2563eb',
      email: currentUser.email,
    });
    if (editor && !editor.isDestroyed) {
      editor.commands.updateUser({
        name: currentUser.name,
        color: currentUser.color || '#2563eb',
      });
    }
  }, [provider, editor, currentUser]);

  // Re-render toolbar active states & word count on editor transactions
  useEffect(() => {
    if (!editor) return;
    const handleUpdate = () => setEditorTick((t) => t + 1);
    editor.on('transaction', handleUpdate);
    return () => {
      editor.off('transaction', handleUpdate);
    };
  }, [editor]);

  // Load persisted version snapshots from backend
  useEffect(() => {
    let cancelled = false;
    const fetchVersions = async () => {
      try {
        const res = await fetch(
          `${API_BASE_URL}/api/documents/${encodeURIComponent(docInfo.roomKey)}/versions`
        );
        if (res.ok && !cancelled) {
          const data = (await res.json()) as DocVersion[];
          setVersions(data);
        }
      } catch (err) {
        console.warn('Failed to fetch version history:', err);
      }
    };
    fetchVersions();
    return () => {
      cancelled = true;
    };
  }, [docInfo.roomKey]);

  // Close menu bar dropdowns on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.gdocs-menu-item-wrapper')) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('click', handleClickOutside);
    return () => window.removeEventListener('click', handleClickOutside);
  }, []);

  // Cleanup pending title debounce timer
  useEffect(() => {
    return () => {
      if (titleSaveTimerRef.current) {
        clearTimeout(titleSaveTimerRef.current);
      }
    };
  }, []);

  const persistTitle = async (candidate: string) => {
    if (!isEditor || !docInfo.docId || !authToken) return;
    const trimmed = candidate.trim() || 'Untitled document';
    if (trimmed === latestSavedTitleRef.current) return;

    try {
      const res = await fetch(
        `${API_BASE_URL}/api/documents/${encodeURIComponent(docInfo.docId)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ title: trimmed }),
        }
      );
      if (res.ok) {
        latestSavedTitleRef.current = trimmed;
      }
    } catch (err) {
      console.error('Error updating document title:', err);
    }
  };

  const handleTitleChange = (newTitle: string) => {
    if (!isEditor) return;
    setDocTitle(newTitle);
    if (titleSaveTimerRef.current) {
      clearTimeout(titleSaveTimerRef.current);
    }
    titleSaveTimerRef.current = setTimeout(() => {
      persistTitle(newTitle);
    }, 400);
  };

  const handleTitleBlur = () => {
    if (!isEditor) return;
    if (titleSaveTimerRef.current) {
      clearTimeout(titleSaveTimerRef.current);
      titleSaveTimerRef.current = null;
    }
    const normalized = docTitle.trim() || 'Untitled document';
    if (normalized !== docTitle) setDocTitle(normalized);
    persistTitle(normalized);
  };

  const toggleStar = () => {
    const set = loadStarredSet();
    if (set.has(docInfo.roomKey)) {
      set.delete(docInfo.roomKey);
      setIsStarred(false);
    } else {
      set.add(docInfo.roomKey);
      setIsStarred(true);
    }
    localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(Array.from(set)));
  };

  const handleCopyShareLink = () => {
    const baseUrl = window.location.origin + window.location.pathname;
    const targetHash =
      sharePermission === 'viewer'
        ? docInfo.viewToken
        : docInfo.docId || docInfo.roomKey;
    navigator.clipboard.writeText(`${baseUrl}#${targetHash}`);
    setShareCopied(true);
    setTimeout(() => setShareCopied(false), 2500);
  };

  const exportToPDF = () => {
    setOpenMenu(null);
    window.print();
  };

  const exportToMarkdown = () => {
    setOpenMenu(null);
    if (!editor) return;

    const markdown = tiptapJsonToMarkdown(editor.getJSON());
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${docTitle.trim() || 'document'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const saveVersion = async () => {
    if (!editor || !isEditor || !authToken || isSavingSnapshot) return;
    const content = editor.getHTML();
    if (!content || content === '<p></p>') return;

    setIsSavingSnapshot(true);
    try {
      const res = await fetch(
        `${API_BASE_URL}/api/documents/${encodeURIComponent(docInfo.roomKey)}/versions`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            content,
            color: currentUser.color,
          }),
        }
      );
      if (res.ok) {
        const saved = (await res.json()) as DocVersion;
        setVersions((prev) => [saved, ...prev]);
      }
    } catch (err) {
      console.error('Failed to save snapshot:', err);
    } finally {
      setIsSavingSnapshot(false);
    }
  };

  const restoreVersion = (version: DocVersion) => {
    if (!editor || !isEditor) return;
    editor.commands.setContent(version.content);
  };

  const formatSnapshotTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'Just now';
    return d.toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (!editor) {
    return null;
  }

  const plainText = editor.getText().trim();
  const wordCount = plainText ? plainText.split(/\s+/).length : 0;
  const charCount = editor.getText().length;

  return (
    <div className="doc-container">
      <header className="gdocs-header">
        <div className="gdocs-header-left">
          <div
            className="gdocs-logo"
            title="Back to CollabDocs Home"
            onClick={() => navigateToHash('')}
          >
            <svg viewBox="0 0 40 40" width="36" height="36">
              <path
                d="M25.333 4H10.667C8.467 4 6.68 5.8 6.68 8L6.667 32c0 2.2 1.787 4 3.987 4H29.333c2.2 0 4-1.8 4-4V12L25.333 4z"
                fill="#4285F4"
              />
              <path d="M25.333 4V12H33.333L25.333 4z" fill="#A1C2FA" />
              <path
                d="M26.667 22.667H13.333V20h13.334v2.667zm0 5.333H13.333V25.333h13.334V28zM13.333 17.333h8v-2.666h-8v2.666z"
                fill="#FFFFFF"
              />
            </svg>
          </div>

          <div className="gdocs-title-block">
            <div className="gdocs-title-row">
              <input
                type="text"
                value={docTitle}
                onChange={(e) => handleTitleChange(e.target.value)}
                onBlur={handleTitleBlur}
                readOnly={!isEditor}
                className={`gdocs-title-input ${!isEditor ? 'is-readonly' : ''}`}
                title={isEditor ? 'Rename document' : 'Document title (view-only)'}
              />
              <button
                className={`gdocs-icon-btn ${isStarred ? 'is-starred' : ''}`}
                onClick={toggleStar}
                title={isStarred ? 'Remove star' : 'Star document'}
              >
                <Star size={14} className="star-icon" fill={isStarred ? 'currentColor' : 'none'} />
              </button>
              <div className={`gdocs-save-status status-${connectionStatus}`}>
                {connectionStatus === 'disconnected' ? <CloudOff size={14} /> : <Cloud size={14} />}
                <span>
                  {connectionStatus === 'connected'
                    ? 'Synced'
                    : connectionStatus === 'connecting'
                      ? 'Connecting...'
                      : 'Reconnecting...'}
                </span>
              </div>
              {showWordCount && (
                <span className="gdocs-word-count" title={`${charCount} characters`}>
                  {wordCount} {wordCount === 1 ? 'word' : 'words'}
                </span>
              )}
              <button
                onClick={() => setIsHistoryOpen((prev) => !prev)}
                className="gdocs-icon-btn history-toggle-btn"
                title="Version history"
              >
                <History size={14} />
              </button>
            </div>

            <nav className="gdocs-menu-bar">
              <div className="gdocs-menu-item-wrapper">
                <span
                  onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
                  className={openMenu === 'file' ? 'is-active' : ''}
                >
                  File
                </span>
                {openMenu === 'file' && (
                  <div className="gdocs-dropdown">
                    <div className="dropdown-label">Download</div>
                    <button onClick={exportToPDF} className="dropdown-item">
                      <FileText size={15} />
                      <span>PDF Document (.pdf)</span>
                    </button>
                    <button onClick={exportToMarkdown} className="dropdown-item">
                      <Code size={15} />
                      <span>Markdown (.md)</span>
                    </button>
                    <div className="dropdown-divider" />
                    <div className="dropdown-label">History</div>
                    <button
                      onClick={() => {
                        setOpenMenu(null);
                        setIsHistoryOpen(true);
                      }}
                      className="dropdown-item"
                    >
                      <History size={15} />
                      <span>Version history</span>
                    </button>
                  </div>
                )}
              </div>

              {isEditor && (
                <div className="gdocs-menu-item-wrapper">
                  <span
                    onClick={() => setOpenMenu(openMenu === 'edit' ? null : 'edit')}
                    className={openMenu === 'edit' ? 'is-active' : ''}
                  >
                    Edit
                  </span>
                  {openMenu === 'edit' && (
                    <div className="gdocs-dropdown">
                      <button
                        onClick={() => {
                          editor.chain().focus().undo().run();
                          setOpenMenu(null);
                        }}
                        className="dropdown-item"
                      >
                        <Undo size={15} />
                        <span>Undo</span>
                      </button>
                      <button
                        onClick={() => {
                          editor.chain().focus().redo().run();
                          setOpenMenu(null);
                        }}
                        className="dropdown-item"
                      >
                        <Redo size={15} />
                        <span>Redo</span>
                      </button>
                      <div className="dropdown-divider" />
                      <button
                        onClick={() => {
                          editor.chain().focus().selectAll().run();
                          setOpenMenu(null);
                        }}
                        className="dropdown-item"
                      >
                        <FileText size={15} />
                        <span>Select all</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="gdocs-menu-item-wrapper">
                <span
                  onClick={() => setOpenMenu(openMenu === 'view' ? null : 'view')}
                  className={openMenu === 'view' ? 'is-active' : ''}
                >
                  View
                </span>
                {openMenu === 'view' && (
                  <div className="gdocs-dropdown">
                    <button
                      onClick={() => {
                        setShowWordCount((v) => !v);
                        setOpenMenu(null);
                      }}
                      className="dropdown-item"
                    >
                      <Check size={15} style={{ opacity: showWordCount ? 1 : 0 }} />
                      <span>Show word count</span>
                    </button>
                    <button
                      onClick={() => {
                        setIsHistoryOpen((v) => !v);
                        setOpenMenu(null);
                      }}
                      className="dropdown-item"
                    >
                      <History size={15} />
                      <span>{isHistoryOpen ? 'Hide version history' : 'Show version history'}</span>
                    </button>
                  </div>
                )}
              </div>

              {isEditor && (
                <>
                  <div className="gdocs-menu-item-wrapper">
                    <span
                      onClick={() => setOpenMenu(openMenu === 'insert' ? null : 'insert')}
                      className={openMenu === 'insert' ? 'is-active' : ''}
                    >
                      Insert
                    </span>
                    {openMenu === 'insert' && (
                      <div className="gdocs-dropdown">
                        <button
                          onClick={() => {
                            editor.chain().focus().toggleCodeBlock().run();
                            setOpenMenu(null);
                          }}
                          className="dropdown-item"
                        >
                          <Code size={15} />
                          <span>Code block</span>
                        </button>
                        <button
                          onClick={() => {
                            editor.chain().focus().setHorizontalRule().run();
                            setOpenMenu(null);
                          }}
                          className="dropdown-item"
                        >
                          <Minus size={15} />
                          <span>Horizontal line</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="gdocs-menu-item-wrapper">
                    <span
                      onClick={() => setOpenMenu(openMenu === 'format' ? null : 'format')}
                      className={openMenu === 'format' ? 'is-active' : ''}
                    >
                      Format
                    </span>
                    {openMenu === 'format' && (
                      <div className="gdocs-dropdown">
                        <button
                          onClick={() => {
                            editor.chain().focus().toggleBold().run();
                            setOpenMenu(null);
                          }}
                          className="dropdown-item"
                        >
                          <Bold size={15} />
                          <span>Bold</span>
                        </button>
                        <button
                          onClick={() => {
                            editor.chain().focus().toggleItalic().run();
                            setOpenMenu(null);
                          }}
                          className="dropdown-item"
                        >
                          <Italic size={15} />
                          <span>Italic</span>
                        </button>
                        <button
                          onClick={() => {
                            editor.chain().focus().toggleUnderline().run();
                            setOpenMenu(null);
                          }}
                          className="dropdown-item"
                        >
                          <UnderlineIcon size={15} />
                          <span>Underline</span>
                        </button>
                        <div className="dropdown-divider" />
                        <button
                          onClick={() => {
                            editor.chain().focus().unsetAllMarks().run();
                            setOpenMenu(null);
                          }}
                          className="dropdown-item"
                        >
                          <RemoveFormatting size={15} />
                          <span>Clear formatting</span>
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}

              <div className="gdocs-menu-item-wrapper">
                <span
                  onClick={() => setOpenMenu(openMenu === 'help' ? null : 'help')}
                  className={openMenu === 'help' ? 'is-active' : ''}
                >
                  Help
                </span>
                {openMenu === 'help' && (
                  <div className="gdocs-dropdown">
                    <button
                      onClick={() => {
                        setOpenMenu(null);
                        setShowShortcutsModal(true);
                      }}
                      className="dropdown-item"
                    >
                      <HelpCircle size={15} />
                      <span>Keyboard shortcuts</span>
                    </button>
                  </div>
                )}
              </div>
            </nav>
          </div>
        </div>

        <div className="gdocs-header-right">
          {!isEditor && (
            <div className="gdocs-view-tag">
              <Eye size={14} />
              <span>View only</span>
            </div>
          )}

          <div className="gdocs-avatars-group">
            {activeUsers
              .filter((user) => user.name !== currentUser.name)
              .map((user) => (
                <div
                  key={user.clientId}
                  className="gdocs-avatar"
                  style={{ backgroundColor: user.color }}
                >
                  {user.name.charAt(0).toUpperCase()}
                  <span className="avatar-tooltip">{user.name}</span>
                </div>
              ))}
          </div>

          <AccountPopover />

          <button
            onClick={() => setIsShareModalOpen(true)}
            className="gdocs-share-btn"
            title="Share document permissions"
          >
            <Lock size={15} />
            <span>Share</span>
          </button>
        </div>
      </header>

      {isEditor ? (
        <div className="gdocs-toolbar">
          <button
            onClick={() => editor.chain().focus().undo().run()}
            title="Undo (Ctrl+Z)"
            className="toolbar-btn"
          >
            <Undo size={16} />
          </button>
          <button
            onClick={() => editor.chain().focus().redo().run()}
            title="Redo (Ctrl+Y)"
            className="toolbar-btn"
          >
            <Redo size={16} />
          </button>

          <div className="gdocs-divider" />

          <button
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            className={`toolbar-btn ${editor.isActive('heading', { level: 1 }) ? 'is-active' : ''}`}
            title="Heading 1"
          >
            <Heading1 size={16} />
          </button>
          <button
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            className={`toolbar-btn ${editor.isActive('heading', { level: 2 }) ? 'is-active' : ''}`}
            title="Heading 2"
          >
            <Heading2 size={16} />
          </button>

          <div className="gdocs-divider" />

          <button
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={`toolbar-btn ${editor.isActive('bold') ? 'is-active' : ''}`}
            title="Bold (Ctrl+B)"
          >
            <Bold size={16} />
          </button>
          <button
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={`toolbar-btn ${editor.isActive('italic') ? 'is-active' : ''}`}
            title="Italic (Ctrl+I)"
          >
            <Italic size={16} />
          </button>
          <button
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            className={`toolbar-btn ${editor.isActive('underline') ? 'is-active' : ''}`}
            title="Underline (Ctrl+U)"
          >
            <UnderlineIcon size={16} />
          </button>

          <div className="gdocs-divider" />

          <button
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            className={`toolbar-btn ${editor.isActive('bulletList') ? 'is-active' : ''}`}
            title="Bulleted list"
          >
            <List size={16} />
          </button>
          <button
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            className={`toolbar-btn ${editor.isActive('orderedList') ? 'is-active' : ''}`}
            title="Numbered list"
          >
            <ListOrdered size={16} />
          </button>
        </div>
      ) : (
        <div className="gdocs-view-banner">
          <Eye size={15} />
          <span>
            You are viewing this document in read-only mode. Live edits by collaborators appear automatically.
          </span>
        </div>
      )}

      <div className="gdocs-workspace">
        <div className="gdocs-desk">
          <div className="gdocs-paper">
            <EditorContent editor={editor} />
          </div>
        </div>

        {isHistoryOpen && (
          <aside className="gdocs-history-sidebar">
            <div className="history-header">
              <div className="history-title-group">
                <History size={16} />
                <h3>Version history</h3>
              </div>
              <button
                onClick={() => setIsHistoryOpen(false)}
                className="history-close-btn"
                title="Close version history"
              >
                <X size={16} />
              </button>
            </div>

            {isEditor && (
              <div className="history-actions">
                <button
                  onClick={saveVersion}
                  disabled={isSavingSnapshot}
                  className="history-snapshot-btn"
                >
                  {isSavingSnapshot ? 'Saving...' : '+ Save snapshot'}
                </button>
              </div>
            )}

            <div className="history-list">
              {versions.length === 0 ? (
                <div className="history-empty">
                  <p>No snapshots saved yet.</p>
                  <span>
                    {isEditor
                      ? 'Click "+ Save snapshot" to record the current state of this document.'
                      : 'Saved document snapshots will appear here.'}
                  </span>
                </div>
              ) : (
                versions.map((ver) => (
                  <div key={ver.id} className="history-card">
                    <div className="history-card-header">
                      <span className="history-time">{formatSnapshotTime(ver.created_at)}</span>
                      {isEditor && (
                        <button
                          onClick={() => restoreVersion(ver)}
                          className="history-restore-btn"
                          title="Restore this version"
                        >
                          Restore
                        </button>
                      )}
                    </div>
                    <div className="history-card-user">
                      <span
                        className="history-user-badge"
                        style={{ backgroundColor: ver.author_color }}
                      />
                      <span className="history-user-name">{ver.author_name}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        )}
      </div>

      {isShareModalOpen && (
        <div className="gdocs-modal-overlay" onClick={() => setIsShareModalOpen(false)}>
          <div className="gdocs-share-modal" onClick={(e) => e.stopPropagation()}>
            <div className="share-modal-header">
              <h3>Share "{docTitle}"</h3>
              <button
                onClick={() => setIsShareModalOpen(false)}
                className="share-modal-close-btn"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="share-modal-body">
              <div className="share-section-title">People with access</div>
              <div className="share-access-card" style={{ marginBottom: 12 }}>
                <div
                  className="share-access-icon-wrapper"
                  style={{
                    backgroundColor:
                      docInfo.ownerId === currentUser.id
                        ? currentUser.color || '#2563eb'
                        : '#e8f0fe',
                    color: docInfo.ownerId === currentUser.id ? '#ffffff' : '#1a73e8',
                    fontWeight: 600,
                    fontSize: 14,
                  }}
                >
                  {(docInfo.ownerName || currentUser.name).charAt(0).toUpperCase()}
                </div>
                <div className="share-access-text">
                  <span className="share-access-main">
                    {docInfo.ownerName || currentUser.name}{' '}
                    {!docInfo.ownerId || docInfo.ownerId === currentUser.id ? '(you)' : ''}
                  </span>
                  <span className="share-access-desc">
                    {docInfo.ownerEmail || currentUser.email}
                  </span>
                </div>
                <span className="share-owner-tag">Owner</span>
              </div>

              <div className="share-section-title">General access</div>
              <div className="share-access-card">
                <div className="share-access-icon-wrapper">
                  <Globe size={20} />
                </div>
                <div className="share-access-text">
                  <span className="share-access-main">Anyone with the link</span>
                  <span className="share-access-desc">
                    {sharePermission === 'editor'
                      ? 'Anyone with this link can make live edits'
                      : 'Anyone with this link can only view'}
                  </span>
                </div>
                <div className="share-permission-picker">
                  <select
                    value={sharePermission}
                    disabled={!isEditor}
                    onChange={(e) =>
                      setSharePermission(e.target.value as 'editor' | 'viewer')
                    }
                    className="share-role-select"
                  >
                    {isEditor && <option value="editor">Editor</option>}
                    <option value="viewer">Viewer</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="share-modal-footer">
              <button
                onClick={handleCopyShareLink}
                className={`share-copy-btn ${shareCopied ? 'copied' : ''}`}
              >
                {shareCopied ? <Check size={16} /> : <Link2 size={16} />}
                <span>{shareCopied ? 'Link copied' : 'Copy link'}</span>
              </button>

              <button
                onClick={() => setIsShareModalOpen(false)}
                className="share-done-btn"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {showShortcutsModal && (
        <div className="gdocs-modal-overlay" onClick={() => setShowShortcutsModal(false)}>
          <div className="gdocs-share-modal" onClick={(e) => e.stopPropagation()}>
            <div className="share-modal-header">
              <h3>Keyboard shortcuts</h3>
              <button
                onClick={() => setShowShortcutsModal(false)}
                className="share-modal-close-btn"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="share-modal-body">
              <div className="shortcuts-grid">
                <div className="shortcut-row"><span>Bold</span><kbd>Ctrl + B</kbd></div>
                <div className="shortcut-row"><span>Italic</span><kbd>Ctrl + I</kbd></div>
                <div className="shortcut-row"><span>Underline</span><kbd>Ctrl + U</kbd></div>
                <div className="shortcut-row"><span>Undo</span><kbd>Ctrl + Z</kbd></div>
                <div className="shortcut-row"><span>Redo</span><kbd>Ctrl + Y</kbd></div>
              </div>
            </div>
            <div className="share-modal-footer" style={{ justifyContent: 'flex-end' }}>
              <button onClick={() => setShowShortcutsModal(false)} className="share-done-btn">
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
