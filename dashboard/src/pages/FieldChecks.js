import React, { useState, useEffect } from 'react';
import { fieldCheckAPI, photoUrl } from '../services/api';
import { ClipboardList, RefreshCw, MapPin, X } from 'lucide-react';
import toast from 'react-hot-toast';

// Admin view of the on-site NAP checks technicians submit from the mobile app.
// The API returns one row per field check with its issues aggregated into an array.
const FieldChecks = () => {
  const [fieldChecks, setFieldChecks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    fetchFieldChecks();
  }, []);

  const fetchFieldChecks = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fieldCheckAPI.getAdmin();
      setFieldChecks(res.data || []);
    } catch (err) {
      const message = err.response?.data?.error || 'Failed to load field checks';
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const statusBadge = (status) => {
    if (status === 'synced') return 'badge badge-green';
    if (status === 'draft') return 'badge badge-orange';
    return 'badge badge-blue';
  };

  const allPhotos = (fc) => {
    const photos = [fc.selfie_photo_url, fc.site_photo_url];
    (fc.additional_photo_urls || []).forEach((url) => photos.push(url));
    return photos.filter(Boolean);
  };

  return (
    <div className="field-checks-page">
      <div className="page-header">
        <div>
          <h1>Field Checks</h1>
          <p className="subtitle">On-site NAP verification submitted by technicians</p>
        </div>
        <button onClick={fetchFieldChecks} className="btn btn-primary" disabled={loading}>
          <RefreshCw size={18} />
          Refresh
        </button>
      </div>

      {loading && <div className="loading">Loading field checks...</div>}

      {!loading && error && (
        <div className="card">
          <div className="card-body">
            <p>{error}</p>
          </div>
        </div>
      )}

      {!loading && !error && fieldChecks.length === 0 && (
        <div className="card">
          <div className="card-body empty-state">
            <ClipboardList size={40} />
            <p>No field checks found</p>
            <span>Submissions from the mobile app will appear here.</span>
          </div>
        </div>
      )}

      {!loading && !error && fieldChecks.length > 0 && (
        <div className="card">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>NAP ID</th>
                <th>Technician</th>
                <th>Status</th>
                <th>Issues</th>
                <th>Photos</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {fieldChecks.map((fc, index) => {
                const issues = fc.issues || [];
                return (
                  <tr key={fc.id}>
                    <td>{index + 1}</td>
                    <td>{fc.nap_id}</td>
                    <td>
                      <div className="employee-cell">
                        <div className="avatar">{(fc.technician_name || '?').charAt(0)}</div>
                        <div>
                          <span className="name">{fc.technician_name || '—'}</span>
                          <span className="id">{fc.employee_id || ''}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className={statusBadge(fc.status)}>{fc.status}</span>
                    </td>
                    <td>
                      {issues.length === 0
                        ? '—'
                        : issues.map((i, n) => (
                            <span key={n} className="badge badge-orange" style={{ marginRight: 4 }}>
                              {i.type}{i.severity ? ` · ${i.severity}` : ''}
                            </span>
                          ))}
                    </td>
                    <td>{allPhotos(fc).length}</td>
                    <td>{fc.created_at ? new Date(fc.created_at).toLocaleDateString() : '—'}</td>
                    <td>
                      <button className="btn btn-icon" title="View details" onClick={() => setSelected(fc)}>
                        <ClipboardList size={16} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <div className="modal-overlay" onClick={() => setSelected(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Field Check — {selected.nap_id}</h2>
              <button className="modal-close" onClick={() => setSelected(null)}>
                <X size={20} />
              </button>
            </div>
            <div className="modal-details" style={{ padding: 24 }}>
              <p>
                <strong>Technician:</strong> {selected.technician_name || '—'}
                {selected.employee_id ? ` (${selected.employee_id})` : ''}
              </p>
              <p>
                <strong>Status:</strong> {selected.status} &nbsp;·&nbsp;
                <strong> Submitted:</strong>{' '}
                {selected.created_at ? new Date(selected.created_at).toLocaleString() : '—'}
              </p>
              <p>
                <MapPin size={14} />{' '}
                {selected.latitude && selected.longitude
                  ? `${selected.latitude}, ${selected.longitude}${selected.accuracy_m ? ` (±${selected.accuracy_m}m)` : ''}`
                  : 'No GPS recorded'}
              </p>

              <h3 style={{ marginTop: 18 }}>Issues</h3>
              {(selected.issues || []).length === 0 ? (
                <p>No issues reported.</p>
              ) : (
                <ul style={{ paddingLeft: 18 }}>
                  {(selected.issues || []).map((issue, n) => (
                    <li key={n} style={{ marginBottom: 6 }}>
                      <span className="badge badge-orange" style={{ marginRight: 6 }}>
                        {issue.type}{issue.severity ? ` · ${issue.severity}` : ''}
                      </span>
                      {issue.notes || '—'}
                    </li>
                  ))}
                </ul>
              )}

              <h3 style={{ marginTop: 18 }}>Photos</h3>
              {allPhotos(selected).length === 0 ? (
                <p>No photos uploaded.</p>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  {allPhotos(selected).map((url, n) => (
                    <a key={n} href={photoUrl(url)} target="_blank" rel="noreferrer">
                      <img src={photoUrl(url)} alt={`Field check photo ${n + 1}`} className="table-photo" style={{ width: 120, height: 120 }} />
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default FieldChecks;
