
import { useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { Eye } from 'lucide-react';
import AdminDataTable from '../../components/admin/AdminDataTable';
import StatusBadge from '../../components/admin/StatusBadge';
import ConfirmationModal from '../../components/admin/ConfirmationModal';
import { AdminModal, PageHeading } from './UserManagement';
import { updateMachineStatus } from '../../services/adminService';

function MachineManagement() {
  const { data, loading, error: dataError } = useOutletContext();

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All categories');
  const [provider, setProvider] = useState('All providers');
  const [status, setStatus] = useState('All Statuses');
  const [selected, setSelected] = useState(null);
  const [pendingStatusChange, setPendingStatusChange] = useState(null);
  const [statusOverrides, setStatusOverrides] = useState({});
  const [updatingMachineId, setUpdatingMachineId] = useState('');
  const [statusMessage, setStatusMessage] = useState(null);

  const providers = [
    ...new Set(data.machines.map((machine) => machine.provider).filter(Boolean)),
  ];

  const categories = [
    ...new Set(data.machines.map((machine) => machine.category).filter(Boolean)),
  ];

  const machines = useMemo(
    () =>
      data.machines.map((machine) => ({
        ...machine,
        status:
          statusOverrides[machine.id] ||
          (String(machine.status || '').toLowerCase() === 'inactive'
            ? 'Inactive'
            : 'Active'),
      })),
    [data.machines, statusOverrides]
  );

  const visible = useMemo(
    () =>
      machines.filter((machine) => {
        const term = search.trim().toLowerCase();

        const matchesText =
          !term ||
          [
            machine.id,
            machine.name,
            machine.provider,
            machine.location,
          ].some((value) =>
            String(value || '').toLowerCase().includes(term)
          );

        return (
          matchesText &&
          (category === 'All categories' || machine.category === category) &&
          (provider === 'All providers' || machine.provider === provider) &&
          (status === 'All Statuses' || machine.status === status)
        );
      }),
    [machines, search, category, provider, status]
  );

  const columns = [
    {
      key: 'id',
      label: 'Machine ID',
      render: (machine) => machine.id.toUpperCase(),
    },
    {
      key: 'name',
      label: 'Machine Name',
    },
    {
      key: 'category',
      label: 'Category',
    },
    {
      key: 'provider',
      label: 'Provider Company',
    },
    {
      key: 'location',
      label: 'Location',
    },
    {
      key: 'rate',
      label: 'Hourly Rate',
      render: (machine) =>
        `₹${Number(machine.rate || 0).toLocaleString('en-IN')}/hr`,
      sortValue: (machine) => machine.rate,
    },
    {
      key: 'availability',
      label: 'Availability',
      render: (machine) => (
        <StatusBadge status={machine.availability} />
      ),
    },
    {
      key: 'status',
      label: 'Status',
      render: (machine) => (
        <MachineStatusBadge status={machine.status} />
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      sortable: false,
      render: (machine) => (
        <div className="admin-row-actions">
          <button
            type="button"
            className="admin-icon-action"
            onClick={() => setSelected(machine)}
            aria-label={`View ${machine.name}`}
            title="View details"
          >
            <Eye size={15} />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="admin-page">
      <PageHeading
        eyebrow="MARKETPLACE INVENTORY"
        title="Machine management"
        subtitle="Manage machine account status and monitor operational availability."
      />

      {dataError && (
        <p className="field-error" role="alert">
          {dataError}
        </p>
      )}

      {loading && <p>Loading machine listings...</p>}

      {statusMessage && (
        <p
          className={
            statusMessage.type === 'error'
              ? 'field-error'
              : 'admin-machine-status-success'
          }
          role={statusMessage.type === 'error' ? 'alert' : 'status'}
        >
          {statusMessage.text}
        </p>
      )}

      <section className="admin-panel">
        <div className="admin-toolbar">
          <label className="admin-search">
            <span className="sr-only">Search machines</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search machine, provider, location, or ID"
            />
          </label>

          <label className="admin-filter">
            <span>Category</span>
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              <option>All categories</option>
              {categories.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>

          <label className="admin-filter">
            <span>Provider</span>
            <select
              value={provider}
              onChange={(event) => setProvider(event.target.value)}
            >
              <option>All providers</option>
              {providers.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>

          <label className="admin-filter">
            <span>Status</span>
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option>All Statuses</option>
              <option>Active</option>
              <option>Inactive</option>
            </select>
          </label>
        </div>

        <AdminDataTable
          columns={columns}
          rows={visible}
          pageSize={7}
        />
      </section>

      {selected && (
        <AdminModal
          title={selected.name}
          onClose={() => setSelected(null)}
        >
          {selected.image && (
            <img
              className="admin-machine-preview"
              src={selected.image}
              alt={selected.name}
            />
          )}

          <dl className="admin-detail-list">
            <dt>Machine ID</dt>
            <dd>{selected.id}</dd>

            <dt>Category</dt>
            <dd>{selected.category || 'Not provided'}</dd>

            <dt>Provider</dt>
            <dd>{selected.provider || 'Not provided'}</dd>

            <dt>Manufacturer / model</dt>
            <dd>
              {selected.manufacturer || 'Not provided'} ·{' '}
              {selected.model || 'Not provided'}
            </dd>

            <dt>Location</dt>
            <dd>{selected.location || 'Not provided'}</dd>

            <dt>Availability</dt>
            <dd>
              {selected.hours ?? 0} hours ·{' '}
              {selected.availability || 'Not provided'}
            </dd>

            <dt>Status</dt>
            <dd>
              <MachineStatusBadge status={selected.status} />
            </dd>

            <dt>Hourly rate</dt>
            <dd>
              ₹{Number(selected.rate || 0).toLocaleString('en-IN')}
            </dd>

            <dt>Materials</dt>
            <dd>
              {selected.materials?.join(', ') || 'Not specified'}
            </dd>

            <dt>Description</dt>
            <dd>{selected.description || 'No description'}</dd>
          </dl>
          <button
            type="button"
            className={`admin-button ${
              selected.status === 'Active'
                ? 'admin-button-danger'
                : 'admin-button-primary'
            }`}
            disabled={updatingMachineId === selected.id}
            onClick={() => {
              const nextStatus =
                selected.status === 'Active' ? 'inactive' : 'active';
              if (nextStatus === 'inactive') {
                setPendingStatusChange({ machine: selected, nextStatus });
              } else {
                saveStatus(selected, nextStatus);
              }
            }}
          >
            {updatingMachineId === selected.id
              ? 'Updating...'
              : selected.status === 'Active'
                ? 'Deactivate machine'
                : 'Activate machine'}
          </button>
        </AdminModal>
      )}

      {pendingStatusChange && (
        <ConfirmationModal
          title="Deactivate machine?"
          message={`Deactivate ${pendingStatusChange.machine.name || 'this machine'}? It will be hidden from marketplace searches and production order allocation.`}
          confirmLabel="Deactivate machine"
          tone="danger"
          onClose={() => setPendingStatusChange(null)}
          onConfirm={() => {
            saveStatus(
              pendingStatusChange.machine,
              pendingStatusChange.nextStatus
            ).then(() => setPendingStatusChange(null));
          }}
        />
      )}
    </div>
  );

  async function saveStatus(machine, nextStatus) {
    setStatusMessage(null);
    setUpdatingMachineId(machine.id);

    try {
      await updateMachineStatus(machine.id, nextStatus);
      const displayStatus = nextStatus === 'active' ? 'Active' : 'Inactive';
      setStatusOverrides((current) => ({
        ...current,
        [machine.id]: displayStatus,
      }));
      setSelected((current) =>
        current?.id === machine.id
          ? { ...current, status: displayStatus }
          : current
      );
      setStatusMessage({
        type: 'success',
        text: `${machine.name || 'Machine'} is now ${displayStatus.toLowerCase()}.`,
      });
    } catch (error) {
      setStatusMessage({
        type: 'error',
        text: error.message || 'Unable to update machine status.',
      });
    } finally {
      setUpdatingMachineId('');
    }
  }
}

function MachineStatusBadge({ status }) {
  const tone = status === 'Active' ? 'success' : 'neutral';

  return (
    <span className={`admin-status-badge admin-status-${tone}`}>
      {status}
    </span>
  );
}

export default MachineManagement;
