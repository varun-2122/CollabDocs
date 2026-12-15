import React, { useState, useEffect } from 'react';
import {
  Search,
  Plus,
  MoreVertical,
  FileText,
  Trash2,
  Edit2,
  ExternalLink,
  RefreshCw,
  Link2,
  Check,
  AlertCircle,
  X,
} from 'lucide-react';
import { API_BASE_URL, generateDocId, navigateToHash } from '../config';
import { useAuth } from '../context/authTypes';
import { AccountPopover } from './AccountPopover';
import './Dashboard.css';

interface DocItem {
  id: string;
  title: string;
  view_token?: string;
  owner_id?: string | null;
  owner_name?: string | null;
  owner_email?: string | null;
  created_at: string;
  updated_at: string;
}

export const Dashboard = () => {
  const { currentUser, authToken, isLoggedIn, isAuthReady } = useAuth();
  const [documents, setDocuments] = useState<DocItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [copiedDocId, setCopiedDocId] = useState<string | null>(null);

  // Clean inline modals for Rename and Delete confirmation
  const [renameTarget, setRenameTarget] = useState<DocItem | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<DocItem | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthReady) return;

    if (!isLoggedIn || !authToken) {
      const timer = setTimeout(() => {
        setDocuments([]);
        setIsLoading(false);
        setErrorMessage(null);
      }, 0);
      return () => clearTimeout(timer);
    }

    let cancelled = false;
    const fetchDocuments = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/documents`, {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || `Server returned ${res.status}`);
        }
        const data = (await res.json()) as DocItem[];
        if (!cancelled) {
          setDocuments(data);
          setErrorMessage(null);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to reach CollabDocs server'
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    fetchDocuments();
    return () => {
      cancelled = true;
    };
  }, [isAuthReady, isLoggedIn, authToken, currentUser.id, refreshNonce]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.doc-menu-wrapper')) {
        setMenuOpenId(null);
      }
    };
    window.addEventListener('click', handleClickOutside);
    return () => window.removeEventListener('click', handleClickOutside);
  }, []);

  const handleRefresh = () => {
    setIsLoading(true);
    setErrorMessage(null);
    setRefreshNonce((n) => n + 1);
  };

  const handleCreateBlank = async () => {
    if (!isLoggedIn || !authToken) {
      setErrorMessage('Please sign in using the profile menu to create a document.');
      return;
    }

    const newId = generateDocId();
    try {
      const res = await fetch(`${API_BASE_URL}/api/documents`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          id: newId,
          title: 'Untitled document',
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        setErrorMessage(payload.error || 'Failed to create document');
        return;
      }
      navigateToHash(newId);
    } catch (err) {
      console.error('Error saving new document to DB:', err);
      setErrorMessage('Could not connect to server to create document.');
    }
  };

  const openRenameModal = (doc: DocItem, e: React.MouseEvent) => {
    e.stopPropagation();
    setMenuOpenId(null);
    setActionError(null);
    setRenameTarget(doc);
    setRenameValue(doc.title);
  };

  const submitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !authToken) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setActionError('Document title cannot be empty.');
      return;
    }

    try {
      const res = await fetch(`${API_BASE_URL}/api/documents/${encodeURIComponent(renameTarget.id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ title: trimmed }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(payload.error || 'Failed to rename document.');
        return;
      }
      const updated = (await res.json()) as DocItem;
      setDocuments((prev) =>
        prev.map((d) => (d.id === renameTarget.id ? { ...d, title: updated.title, updated_at: updated.updated_at } : d))
      );
      setRenameTarget(null);
    } catch {
      setActionError('Network error while renaming document.');
    }
  };

  const openDeleteModal = (doc: DocItem, e: React.MouseEvent) => {
    e.stopPropagation();
    setMenuOpenId(null);
    setActionError(null);
    setDeleteTarget(doc);
  };

  const confirmDelete = async () => {
    if (!deleteTarget || !authToken) return;
    try {
      const res = await fetch(`${API_BASE_URL}/api/documents/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        setActionError(payload.error || 'Failed to delete document.');
        return;
      }
      setDocuments((prev) => prev.filter((d) => d.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch {
      setActionError('Network error while deleting document.');
    }
  };

  const handleCopyLink = (docId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const link = `${window.location.origin}${window.location.pathname}#${docId}`;
    navigator.clipboard.writeText(link);
    setCopiedDocId(docId);
    setTimeout(() => setCopiedDocId(null), 1800);
    setMenuOpenId(null);
  };

  const formatDate = (isoString: string) => {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return 'Recently';
    return date.toLocaleDateString([], {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const filteredDocs = documents.filter((doc) =>
    doc.title.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="dashboard-container">
      <header className="dashboard-header">
        <div className="dashboard-brand" onClick={() => navigateToHash('')}>
          <div className="dashboard-logo" title="CollabDocs Home">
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
          <span className="dashboard-title">CollabDocs</span>
        </div>

        <div className="dashboard-search-wrapper">
          <Search size={18} className="search-icon" />
          <input
            type="text"
            placeholder="Search your documents..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="dashboard-search-input"
          />
        </div>

        <div className="dashboard-header-right">
          <button onClick={handleRefresh} className="refresh-btn" title="Refresh documents">
            <RefreshCw size={16} />
          </button>
          <AccountPopover />
        </div>
      </header>

      <section className="dashboard-templates-section">
        <div className="templates-content">
          <div className="section-title">Start a new document</div>
          <div className="templates-row">
            <div className="template-card-wrapper" onClick={handleCreateBlank}>
              <div className="template-card blank-card">
                <div className="plus-icon-container">
                  <Plus size={36} className="plus-icon" />
                </div>
              </div>
              <span className="template-label">Blank document</span>
            </div>
          </div>
        </div>
      </section>

      <main className="dashboard-recent-section">
        <div className="recent-header">
          <h2>Recent documents</h2>
          <span className="doc-count">
            {filteredDocs.length} {filteredDocs.length === 1 ? 'document' : 'documents'}
          </span>
        </div>

        {errorMessage && (
          <div className="dashboard-error-banner">
            <div className="dashboard-error-text">
              <AlertCircle size={16} />
              <span>{errorMessage}</span>
            </div>
            <button onClick={handleRefresh} className="dashboard-retry-btn">
              Retry
            </button>
          </div>
        )}

        {!isLoggedIn ? (
          <div className="dashboard-empty">
            <FileText size={48} className="empty-icon" />
            <h3>Sign in to view your documents</h3>
            <p>Select a Collaborator Profile or sign in with Google from the account menu in the top right.</p>
          </div>
        ) : isLoading ? (
          <div className="dashboard-loading">
            <RefreshCw size={24} className="spinning" />
            <p>Loading your documents...</p>
          </div>
        ) : filteredDocs.length === 0 ? (
          <div className="dashboard-empty">
            <FileText size={48} className="empty-icon" />
            <h3>{searchQuery ? 'No matching documents' : 'No documents found'}</h3>
            <p>
              {searchQuery
                ? 'Try a different search term or clear the search filter.'
                : 'Click "Blank document" above to create your first collaborative document.'}
            </p>
          </div>
        ) : (
          <div className="docs-grid">
            {filteredDocs.map((doc) => (
              <div
                key={doc.id}
                className="doc-card"
                onClick={() => navigateToHash(doc.id)}
              >
                <div className="doc-card-thumb">
                  <div className="doc-thumb-paper">
                    <div className="doc-thumb-line line-title" />
                    <div className="doc-thumb-line line-body" />
                    <div className="doc-thumb-line line-body short" />
                  </div>
                </div>

                <div className="doc-card-info">
                  <div className="doc-card-title-row">
                    <FileText size={16} className="doc-type-icon" />
                    <span className="doc-card-title" title={doc.title}>
                      {doc.title}
                    </span>
                  </div>

                  <div className="doc-card-meta-row">
                    <span className="doc-card-date">
                      {doc.owner_name
                        ? doc.owner_id === currentUser.id
                          ? 'Owned by me'
                          : doc.owner_name
                        : 'Public'}{' '}
                      • {formatDate(doc.updated_at)}
                    </span>

                    <div className="doc-menu-wrapper" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => setMenuOpenId(menuOpenId === doc.id ? null : doc.id)}
                        className="doc-menu-btn"
                        title="Options"
                      >
                        <MoreVertical size={16} />
                      </button>

                      {menuOpenId === doc.id && (
                        <div className="doc-dropdown">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              window.open(`#${doc.id}`, '_blank');
                              setMenuOpenId(null);
                            }}
                            className="doc-dropdown-item"
                          >
                            <ExternalLink size={14} />
                            <span>Open in new tab</span>
                          </button>
                          <button
                            onClick={(e) => handleCopyLink(doc.id, e)}
                            className="doc-dropdown-item"
                          >
                            {copiedDocId === doc.id ? <Check size={14} /> : <Link2 size={14} />}
                            <span>{copiedDocId === doc.id ? 'Copied!' : 'Copy editor link'}</span>
                          </button>
                          <button
                            onClick={(e) => openRenameModal(doc, e)}
                            className="doc-dropdown-item"
                          >
                            <Edit2 size={14} />
                            <span>Rename</span>
                          </button>
                          <div className="dropdown-divider" />
                          <button
                            onClick={(e) => openDeleteModal(doc, e)}
                            className="doc-dropdown-item danger"
                          >
                            <Trash2 size={14} />
                            <span>Remove</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {renameTarget && (
        <div className="dashboard-modal-backdrop" onClick={() => setRenameTarget(null)}>
          <form
            className="dashboard-modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitRename}
          >
            <div className="dashboard-modal-header">
              <h3>Rename document</h3>
              <button
                type="button"
                className="dashboard-modal-close"
                onClick={() => setRenameTarget(null)}
              >
                <X size={16} />
              </button>
            </div>
            <input
              type="text"
              className="dashboard-modal-input"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              autoFocus
              maxLength={255}
            />
            {actionError && <p className="dashboard-modal-error">{actionError}</p>}
            <div className="dashboard-modal-actions">
              <button
                type="button"
                className="dashboard-btn-secondary"
                onClick={() => setRenameTarget(null)}
              >
                Cancel
              </button>
              <button type="submit" className="dashboard-btn-primary">
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteTarget && (
        <div className="dashboard-modal-backdrop" onClick={() => setDeleteTarget(null)}>
          <div className="dashboard-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="dashboard-modal-header">
              <h3>Delete document?</h3>
              <button
                type="button"
                className="dashboard-modal-close"
                onClick={() => setDeleteTarget(null)}
              >
                <X size={16} />
              </button>
            </div>
            <p className="dashboard-modal-body-text">
              This will permanently remove <strong>"{deleteTarget.title}"</strong> and its version history.
            </p>
            {actionError && <p className="dashboard-modal-error">{actionError}</p>}
            <div className="dashboard-modal-actions">
              <button
                type="button"
                className="dashboard-btn-secondary"
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </button>
              <button type="button" className="dashboard-btn-danger" onClick={confirmDelete}>
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
