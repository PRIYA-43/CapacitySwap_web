import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  PackageCheck,
  Play,
  Wrench,
  X,
} from 'lucide-react';
import {
  acknowledgeProductionTask,
  completeProductionTask,
  rejectProductionTask,
  startProductionTask,
  subscribeToProviderProductionTasks,
  updateProductionTaskProgress,
} from '../../services/productionOrderService';

function formatDate(value) {
  if (!value) return 'Not available';
  const date = value?.toDate ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}
function formatPrice(value) {
  const amount = Number(value);

  if (!Number.isFinite(amount)) return 'Not available';

  return amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function getProviderTotalPrice(task) {
  if (task.providerTotalPrice != null) {
    return Number(task.providerTotalPrice);
  }

  if (task.taskTotalPrice != null) {
    return Number(task.taskTotalPrice);
  }

  const unitPrice = Number(
    task.productUnitPrice ?? task.unitPrice
  );

  const quantity = Number(task.allocatedQuantity);

  if (!Number.isFinite(unitPrice) || !Number.isFinite(quantity)) {
    return null;
  }

  return unitPrice * quantity;
}

function formatList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join(', ') || 'Not available';
  }
  return value || 'Not available';
}

function formatScheduledHours(value) {
  if (!Array.isArray(value) || !value.length) return 'Not available';
  return value
    .map((session) => `${formatDate(session.date)}: ${session.hours} hours`)
    .join(', ');
}

function statusLabel(status) {
  if (status === 'assigned') return 'Awaiting Acknowledgement';
  if (status === 'accepted') return 'Accepted';
  if (status === 'rejected') return 'Rejected';
  if (status === 'in_progress') return 'In Progress';
  if (status === 'completed') return 'Completed';
  return status || 'Unknown';
}

function isOverdue(task) {
  if (task.status === 'completed') return false;
  const deadline = task.requiredDeadline ||
    task.scheduledCompletionDate ||
    task.suggestedCompletionDate;
  if (!deadline) return false;
  const date = new Date(`${deadline}T23:59:59`);
  return !Number.isNaN(date.getTime()) && date.getTime() < Date.now();
}

function productionTaskLoadError(error) {
  const context = {
    operation: error?.operation || 'read',
    collection: error?.collection || 'assigned production data',
    query: error?.query || 'authenticated provider records',
    code: error?.code || 'unknown',
    message: error?.message || 'Unknown Firestore read error.',
  };
  console.error('Provider production Firestore read failed:', context);

  if (error?.code === 'permission-denied') {
    return `Firestore denied ${context.operation} access to ${context.collection} (${context.query}).`;
  }
  return `Unable to ${context.operation} ${context.collection}. Please try again.`;
}

export default function ProviderProductionOrders() {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [updating, setUpdating] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [progressValues, setProgressValues] = useState({});
  const actionInProgress = useRef(false);

  useEffect(() => {
    try {
      return subscribeToProviderProductionTasks(
        (items, hydrationErrors = []) => {
          setTasks(items);
          setHasLoaded(true);
          setLoading(false);
          const errors = Array.isArray(hydrationErrors)
            ? hydrationErrors
            : [hydrationErrors];
          setLoadError([...new Set(
            errors.filter(Boolean).map(productionTaskLoadError)
          )].join(' '));
        },
        (listenerError) => {
          setLoadError(productionTaskLoadError(listenerError));
          setLoading(false);
        }
      );
    } catch (loadError) {
      setLoadError(productionTaskLoadError(loadError));
      setLoading(false);
      return undefined;
    }
  }, []);

  const selectedTask = tasks.find((task) => task.id === selectedTaskId) || null;

  const metrics = useMemo(() => ({
    total: tasks.length,
    awaiting: tasks.filter((task) => task.status === 'assigned').length,
    active: tasks.filter((task) => task.status === 'in_progress').length,
    completed: tasks.filter((task) => task.status === 'completed').length,
    overdue: tasks.filter(isOverdue).length,
  }), [tasks]);

  const scheduleTasks = useMemo(() => [...tasks].sort((first, second) => {
    const firstDate = first.suggestedStartDate || first.scheduledStartDate || '';
    const secondDate = second.suggestedStartDate || second.scheduledStartDate || '';
    return firstDate.localeCompare(secondDate);
  }), [tasks]);

  const runAction = async (taskId, action, message) => {
    if (actionInProgress.current) return;
    try {
      actionInProgress.current = true;
      setUpdating(taskId);
      setError('');
      await action(taskId);
      setNotice(message);
    } catch (actionError) {
      setError(actionError.message || 'Unable to update this production task.');
    } finally {
      actionInProgress.current = false;
      setUpdating('');
    }
  };

  const saveProgress = async (task) => {
    const value = progressValues[task.id];
    if (value === '' || value === undefined) {
      setError('Enter a completed quantity.');
      return;
    }
    const numericValue = Number(value);
    const allocatedQuantity = Number(task.allocatedQuantity || 0);
    const completedQuantity = Number(task.completedQuantity || 0);
    if (!Number.isInteger(numericValue) || numericValue < 0) {
      setError('Completed quantity must be a non-negative integer.');
      return;
    }
    if (numericValue > allocatedQuantity) {
      setError('Completed quantity cannot exceed the allocated quantity.');
      return;
    }
    if (numericValue < completedQuantity) {
      setError('Completed quantity cannot decrease.');
      return;
    }
    await runAction(
      task.id,
      () => updateProductionTaskProgress(task.id, numericValue),
      'Production progress updated.'
    );
  };

  const completeTask = async (task) => {
    const allocatedQuantity = Number(task.allocatedQuantity || 0);
    const completedQuantity = Number(task.completedQuantity || 0);
    if (task.status !== 'in_progress' || completedQuantity !== allocatedQuantity) {
      setError('Record the full allocated quantity before completing the task.');
      return;
    }
    await runAction(
      task.id,
      () => completeProductionTask(task.id),
      'Production task marked as completed.'
    );
  };

  return (
    <div className="provider-page production-orders-page">
      <div className="dashboard-heading">
        <div>
          <span className="eyebrow-label">PROVIDER MANUFACTURING</span>
          <h1>Production Orders</h1>
          <p>Review and manage production tasks assigned to your machines.</p>
        </div>
      </div>

      {notice && <p className="seeker-success-message" role="status">{notice}</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
      {loadError && <p className="field-error" role="alert">{loadError}</p>}

      {hasLoaded && (
        <section className="metric-grid production-metric-grid" aria-label="Production task summary">
          {[
            { label: 'Total Assigned Tasks', value: metrics.total, icon: ClipboardCheck },
            { label: 'Awaiting Acknowledgement', value: metrics.awaiting, icon: Clock3 },
            { label: 'Active Production', value: metrics.active, icon: Play },
            { label: 'Completed Tasks', value: metrics.completed, icon: PackageCheck },
            { label: 'Overdue Tasks', value: metrics.overdue, icon: AlertTriangle },
          ].map(({ label, value, icon: Icon }) => (
            <article className="metric-card" key={label}>
              <div className="metric-top"><span className="metric-icon"><Icon size={19} /></span></div>
              <strong className="metric-value">{String(value).padStart(2, '0')}</strong>
              <span className="metric-label">{label}</span>
            </article>
          ))}
        </section>
      )}

      <section className="provider-panel production-schedule-section">
        <div className="panel-heading">
          <div><h2>Production Schedule</h2><p>Upcoming, accepted, running, overdue, and completed tasks.</p></div>
        </div>
        {loading ? <p>Loading production schedule...</p> : !hasLoaded ? (
          <p>Production schedule is unavailable until assigned tasks can be read.</p>
        ) : scheduleTasks.length ? (
          <div className="production-schedule-list">
            {scheduleTasks.map((task) => (
              <article className="production-schedule-item" key={`schedule-${task.id}`}>
                <div className="production-schedule-date">
                  <CalendarDays size={17} />
                  <span>
                    <small>Start</small>
                    <strong>{formatDate(task.scheduledStartDate || task.suggestedStartDate)}</strong>
                  </span>
                </div>
                <div>
                  <strong>{task.productName}</strong>
                  <small>
                    {task.machineName}
                    {task.machineCategory ? ` · ${task.machineCategory}` : ''}
                    {task.machineManufacturer ? ` · ${task.machineManufacturer}` : ''}
                    {task.machineModel ? ` · ${task.machineModel}` : ''}
                    {' · '}{task.id}
                  </small>
                </div>
                <span className={`booking-status ${task.status === 'completed' ? 'status-approved' : isOverdue(task) ? 'status-rejected' : 'status-pending'}`}>
                  {isOverdue(task) ? 'Overdue' : statusLabel(task.status)}
                </span>
                <span className="production-schedule-due">
                  <small>Expected completion</small>
                  <strong>{formatDate(task.scheduledCompletionDate || task.suggestedCompletionDate || task.requiredDeadline)}</strong>
                </span>
              </article>
            ))}
          </div>
        ) : <p>No production tasks are scheduled yet.</p>}
      </section>

      <section className="provider-panel production-task-list">
        <div className="panel-heading">
          <div><h2>Assigned Production Tasks</h2><p>Tasks allocated to your provider account and machines.</p></div>
        </div>
        {loading ? <p>Loading assigned tasks...</p> : !hasLoaded ? (
          <div className="empty-state"><Wrench size={25} /><h2>Assigned tasks could not be loaded.</h2><p>Check the Firestore permission message above and verify the deployed rules.</p></div>
        ) : tasks.length === 0 ? (
          <div className="empty-state"><Wrench size={25} /><h2>No assigned production tasks.</h2><p>New Seeker allocations will appear here.</p></div>
        ) : (
          <div className="production-task-grid">
            {tasks.map((task) => {
              const allocatedQuantity = Number(task.allocatedQuantity || 0);
              const completedQuantity = Number(task.completedQuantity || 0);
              const remainingQuantity = Math.max(0, allocatedQuantity - completedQuantity);
              const progressPercentage = allocatedQuantity
                ? Math.min(100, Math.max(0, (completedQuantity / allocatedQuantity) * 100))
                : 0;

              return (
                <article className="production-task-card" key={task.id}>
                  <div className="production-task-heading">
                    <div>
                      <span className="eyebrow-label">PRODUCTION ORDER {task.orderId || 'Not available'}</span>
                      <h2>{task.productName}</h2>
                    </div>
                    <span className={`booking-status ${task.status === 'completed' ? 'status-approved' : task.status === 'assigned' ? 'status-pending' : 'status-approved'}`}>
                      {statusLabel(task.status)}
                    </span>
                  </div>

                  <dl className="production-task-details">
                    <div><dt>Task ID</dt><dd>{task.id}</dd></div>
                    <div><dt>Machine</dt><dd>{task.machineName}</dd></div>
                    <div><dt>Machine category</dt><dd>{task.machineCategory || 'Not available'}</dd></div>
                    <div><dt>Manufacturer / model</dt><dd>{[task.machineManufacturer, task.machineModel].filter(Boolean).join(' · ') || 'Not available'}</dd></div>
                    <div><dt>Seeker</dt><dd>{task.seekerName}{task.seekerCompanyName ? ` · ${task.seekerCompanyName}` : ''}</dd></div>
                    <div>
  <dt>Allocated quantity</dt>
  <dd>{allocatedQuantity || 'Not available'}</dd>
</div>


<div>
  <dt>Price per unit</dt>
  <dd>
    {task.productUnitPrice != null
      ? formatPrice(task.productUnitPrice)
      : 'Not available'}
  </dd>
</div>

<div>
  <dt>Your production total</dt>
  <dd>
    {getProviderTotalPrice(task) != null
      ? formatPrice(getProviderTotalPrice(task))
      : 'Not available'}
  </dd>
</div>

<div>
  <dt>Estimated production hours</dt>
  <dd>{task.estimatedProductionHours || task.estimatedHours || 'Not available'}</dd>
</div>
                    <div><dt>Deadline</dt><dd>{formatDate(task.requiredDeadline)}</dd></div>
                    <div><dt>Production location</dt><dd>{task.productionLocation || 'Not available'}</dd></div>
                  </dl>

                  {task.status !== 'assigned' && (
                    <div className="production-progress">
                      <div><span>Production progress</span><strong>{progressPercentage.toFixed(1)}%</strong></div>
                      <div className="progress-track"><span style={{ width: `${progressPercentage}%` }} /></div>
                      <small>{completedQuantity} completed · {remainingQuantity} remaining</small>
                    </div>
                  )}

                  <div className="production-task-actions">
                    {task.status === 'assigned' && (
                      <>
                        <button type="button" className="btn btn-primary" disabled={updating === task.id} onClick={() => runAction(task.id, acknowledgeProductionTask, 'Production task accepted.')}>
                          <CheckCircle2 size={16} /> {updating === task.id ? 'Updating...' : 'Accept Task'}
                        </button>
                        <button type="button" className="btn btn-ghost" disabled={updating === task.id} onClick={() => {
                          const rejectionReason = globalThis.prompt?.('Reason for rejecting this production task:', '');
                          if (rejectionReason === null) return;
                          runAction(task.id, () => rejectProductionTask(task.id, rejectionReason), 'Production task rejected.');
                        }}>
                          <X size={16} /> Reject Task
                        </button>
{completedQuantity !== allocatedQuantity && (
  <small>
    Complete all {allocatedQuantity} units before marking
    this task as completed.
  </small>
)}
                      </>
                    )}
                    {task.status === 'accepted' && (
                      <button type="button" className="btn btn-primary" disabled={updating === task.id} onClick={() => runAction(task.id, startProductionTask, 'Production started.')}>
                        <Play size={16} /> {updating === task.id ? 'Starting...' : 'Start Production'}
                      </button>
                    )}
                    {task.status === 'in_progress' && (
                      <>
                        <label className="production-progress-input">
                          <span>Completed quantity</span>
                          <input
                            type="number"
                            min="0"
                            max={allocatedQuantity}
                            step="1"
                            value={progressValues[task.id] ?? completedQuantity}
                            onChange={(event) => setProgressValues((current) => ({ ...current, [task.id]: event.target.value }))}
                          />
                        </label>
                        <button type="button" className="btn btn-secondary" disabled={updating === task.id} onClick={() => saveProgress(task)}>Update Progress</button>
                      </>
                    )}
                    <button type="button" className="btn btn-ghost" onClick={() => setSelectedTaskId(task.id)}>
                      View Details
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {selectedTask && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSelectedTaskId('');
        }}>
          <section className="booking-modal production-task-modal" role="dialog" aria-modal="true" aria-label="Production task details">
            <button type="button" className="icon-button modal-close" onClick={() => setSelectedTaskId('')} aria-label="Close task details"><X size={18} /></button>
            <span className="eyebrow-label">TASK DETAILS</span>
            <h2>{selectedTask.productName}</h2>
            <p>{selectedTask.productDescription || 'No product description was provided.'}</p>
            <dl className="booking-detail-list">
              <div><dt>Production order ID</dt><dd>{selectedTask.orderId || 'Not available'}</dd></div>
              <div><dt>Task ID</dt><dd>{selectedTask.id}</dd></div>
              <div><dt>Machine</dt><dd>{selectedTask.machineName} ({selectedTask.machineId || 'No machine ID'})</dd></div>
              <div><dt>Machine category</dt><dd>{selectedTask.machineCategory || 'Not available'}</dd></div>
              <div><dt>Manufacturer</dt><dd>{selectedTask.machineManufacturer || 'Not available'}</dd></div>
              <div><dt>Model</dt><dd>{selectedTask.machineModel || 'Not available'}</dd></div>
              <div><dt>Seeker / customer</dt><dd>{selectedTask.seekerName}{selectedTask.seekerCompanyName ? ` · ${selectedTask.seekerCompanyName}` : ''}</dd></div>
              <div>
  <dt>Price per unit</dt>
  <dd>
    {selectedTask.productUnitPrice != null
      ? formatPrice(selectedTask.productUnitPrice)
      : 'Not available'}
  </dd>
</div>

<div>
  <dt>Your production total</dt>
  <dd>
    {getProviderTotalPrice(selectedTask) != null
      ? formatPrice(getProviderTotalPrice(selectedTask))
      : 'Not available'}
  </dd>
</div>
              <div><dt>Completed quantity</dt><dd>{selectedTask.completedQuantity || 0}</dd></div>
              <div><dt>Remaining quantity</dt><dd>{Math.max(0, Number(selectedTask.allocatedQuantity || 0) - Number(selectedTask.completedQuantity || 0))}</dd></div>
              <div><dt>Required materials</dt><dd>{formatList(selectedTask.requiredMaterials)}</dd></div>
              <div><dt>Production location</dt><dd>{selectedTask.productionLocation || 'Not available'}</dd></div>
              <div><dt>Capacity</dt><dd>{selectedTask.productionCapacityPerHour ? `${selectedTask.productionCapacityPerHour} units/hour` : 'Not available'}</dd></div>
              <div><dt>Estimated production hours</dt><dd>{selectedTask.estimatedProductionHours || selectedTask.estimatedHours || 'Not available'}</dd></div>
              <div><dt>Suggested start</dt><dd>{formatDate(selectedTask.suggestedStartDate)}</dd></div>
              <div><dt>Suggested completion</dt><dd>{formatDate(selectedTask.suggestedCompletionDate)}</dd></div>
              <div><dt>Scheduled start</dt><dd>{formatDate(selectedTask.scheduledStartDate || selectedTask.suggestedStartDate)}</dd></div>
              <div><dt>Expected completion</dt><dd>{formatDate(selectedTask.scheduledCompletionDate || selectedTask.suggestedCompletionDate)}</dd></div>
              <div><dt>Required deadline</dt><dd>{formatDate(selectedTask.requiredDeadline)}</dd></div>
              <div><dt>Additional requirements</dt><dd>{selectedTask.additionalRequirements || 'None provided'}</dd></div>
              <div><dt>Scheduled working days</dt><dd>{formatList(selectedTask.scheduledWorkingDays)}</dd></div>
              <div><dt>Scheduled working hours</dt><dd>{selectedTask.scheduledWorkingHours || 'Not available'}</dd></div>
              <div><dt>Scheduled sessions</dt><dd>{formatScheduledHours(selectedTask.scheduledHours)}</dd></div>
              <div><dt>Scheduling status</dt><dd>{selectedTask.schedulingStatus || 'Not available'}</dd></div>
              <div><dt>Scheduling notes</dt><dd>{selectedTask.schedulingReason || 'Not available'}</dd></div>
              <div><dt>Deadline feasible</dt><dd>{selectedTask.deadlineFeasible == null ? 'Not available' : selectedTask.deadlineFeasible ? 'Yes' : 'No'}</dd></div>
              <div><dt>Production order status</dt><dd>{selectedTask.order?.status || 'Not available'}</dd></div>
              <div><dt>Provider acceptance</dt><dd>{selectedTask.order?.providerAcceptance
                ? `${selectedTask.order.providerAcceptance.accepted || 0} / ${selectedTask.order.providerAcceptance.required || 0} accepted; ${selectedTask.order.providerAcceptance.rejected || 0} rejected`
                : 'Not available'}</dd></div>
              <div><dt>Overall production progress</dt><dd>{selectedTask.order?.overallProgressPercentage == null
                ? 'Not available'
                : `${selectedTask.order.overallProgressPercentage}%`}</dd></div>
              <div><dt>Order total quantity</dt><dd>{selectedTask.order?.totalQuantity ?? 'Not available'}</dd></div>
              <div><dt>Order allocated quantity</dt><dd>{selectedTask.order?.allocatedQuantity ?? 'Not available'}</dd></div>
              <div><dt>Order remaining quantity</dt><dd>{selectedTask.order?.remainingQuantity ?? 'Not available'}</dd></div>
              <div><dt>Order expected completion</dt><dd>{formatDate(selectedTask.order?.scheduleSummary?.expectedCompletionDate)}</dd></div>
              <div><dt>Total estimated production hours</dt><dd>{selectedTask.order?.scheduleSummary?.totalEstimatedProductionHours ?? 'Not available'}</dd></div>
              <div><dt>Current status</dt><dd>{statusLabel(selectedTask.status)}</dd></div>
              <div><dt>Production start date</dt><dd>{formatDate(selectedTask.productionStartDate)}</dd></div>
              <div><dt>Last updated</dt><dd>{formatDate(selectedTask.lastUpdatedAt || selectedTask.updatedAt)}</dd></div>
            </dl>
            {Array.isArray(selectedTask.milestoneHistory) && selectedTask.milestoneHistory.length > 0 && (
              <div className="production-milestone-history">
                <h3>Task activity</h3>
                {selectedTask.milestoneHistory.map((item, index) => (
                  <p key={`${item.status || item.label || 'activity'}-${index}`}>
                    <strong>{item.status || item.label || 'Activity'}</strong>
                    <small>{formatDate(item.timestamp || item.createdAt)}</small>
                  </p>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
