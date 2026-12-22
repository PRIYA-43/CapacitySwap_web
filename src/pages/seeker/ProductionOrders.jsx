
import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, RotateCcw } from 'lucide-react';

import {
  confirmProductionOrder,
  getProductionOrderPreview,
  subscribeToSeekerProductionOrders,
  subscribeToSeekerProductionTasks,
} from '../../services/productionOrderService';

import { getAllocatableMatches } from '../../services/productionOrderMatching.js';

const blankOrder = {
  title: '',
  description: '',
  machineCategory: '',
  requiredMaterials: '',
  totalQuantity: '',
  unitPrice: '',
  estimatedTotalHours: '',
  deadline: '',
  location: '',
  additionalRequirements: '',
};

function minimumDate() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function ProductionOrders() {
  const [values, setValues] = useState(blankOrder);
  const [errors, setErrors] = useState({});
  const [preview, setPreview] = useState(null);
  const [orders, setOrders] = useState([]);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const [orderTasks, setOrderTasks] = useState([]);

  const confirmationRef = useRef(null);
  const submissionInFlightRef = useRef(false);

  const machineEvaluations = Array.isArray(preview?.machineEvaluations)
    ? preview.machineEvaluations
    : [];

  const allocationCandidates = getAllocatableMatches(preview?.matches);

  const candidateMachineIds = new Set(
    allocationCandidates.map((evaluation) => evaluation.machine.id)
  );

  const rejectedEvaluations = machineEvaluations.filter(
    (evaluation) => !candidateMachineIds.has(evaluation.machine.id)
  );

  const allocatedTasksByMachine = new Map(
    (preview?.tasks || []).map((task) => [task.machineId, task])
  );

  // =====================================
  // SUBSCRIBE TO SEEKER PRODUCTION ORDERS
  // =====================================

  useEffect(() => {
    let active = true;
    let unsubscribe;

    try {
      unsubscribe = subscribeToSeekerProductionOrders(
        (items) => {
          if (active) {
            setOrders(items);
            setLoadingOrders(false);
          }
        },
        (error) => {
          if (active) {
            setSaveError(
              error.message || 'Unable to load production orders.'
            );
            setLoadingOrders(false);
          }
        }
      );
    } catch (error) {
      setSaveError(
        error.message || 'Unable to load production orders.'
      );
      setLoadingOrders(false);
    }

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  // =====================================
  // SUBSCRIBE TO SEEKER PRODUCTION TASKS
  // =====================================

  useEffect(() => {
    let active = true;
    let unsubscribe;

    try {
      unsubscribe = subscribeToSeekerProductionTasks(
        null,
        (items) => {
          if (active) {
            setOrderTasks(items);
          }
        },
        (error) => {
          if (active) {
            setSaveError(
              error.message ||
              'Unable to load provider task statuses.'
            );
          }
        }
      );
    } catch (error) {
      setSaveError(
        error.message ||
        'Unable to load provider task statuses.'
      );
    }

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  // =====================================
  // UPDATE FORM
  // =====================================

  const update = (event) => {
    const { name, value } = event.target;

    setValues((current) => ({
      ...current,
      [name]: value,
    }));

    setErrors((current) => ({
      ...current,
      [name]: '',
    }));

    setPreview(null);
    confirmationRef.current = null;
  };

  // =====================================
  // VALIDATION
  // =====================================

  
const validate = () => {
  const nextErrors = {};

  const requiredFields = [
    'title',
    'description',
    'machineCategory',
    'requiredMaterials',
    'totalQuantity',
    'unitPrice',
    'estimatedTotalHours',
    'deadline',
    'location',
  ];

  requiredFields.forEach((field) => {
    if (!String(values[field] ?? '').trim()) {
      nextErrors[field] = 'This field is required.';
    }
  });

  // Validate production quantity
  const quantity = Number(values.totalQuantity);

  if (
    values.totalQuantity &&
    (!Number.isInteger(quantity) || quantity <= 0)
  ) {
    nextErrors.totalQuantity =
      'Enter a whole quantity greater than zero.';
  }

  // Validate price per unit
  const price = Number(values.unitPrice);

  if (
    values.unitPrice !== '' &&
    (!Number.isFinite(price) || price < 0)
  ) {
    nextErrors.unitPrice =
      'Enter a valid non-negative price per unit.';
  }

  if (
    values.unitPrice &&
    !/^\d+(?:\.\d{1,2})?$/.test(values.unitPrice)
  ) {
    nextErrors.unitPrice =
      'Enter a valid price with up to two decimal places.';
  }

  // Validate estimated production hours
  const hours = Number(values.estimatedTotalHours);

  if (
    values.estimatedTotalHours &&
    (!Number.isFinite(hours) || hours <= 0)
  ) {
    nextErrors.estimatedTotalHours =
      'Estimated hours must be greater than zero.';
  }

  // Validate deadline
  if (values.deadline && values.deadline < minimumDate()) {
    nextErrors.deadline =
      'Choose today or a future deadline.';
  }

  setErrors(nextErrors);

  return Object.keys(nextErrors).length === 0;
};


  // =====================================
  // REVIEW ALLOCATION
  // =====================================

  const review = async (event) => {
    event.preventDefault();

    setSaveError('');
    setNotice('');

    if (!validate()) return;

    try {
      setPreviewing(true);

      const result = await getProductionOrderPreview({
        ...values,
        totalQuantity: Number(values.totalQuantity),
      });

      setPreview(result);
    } catch (error) {
      setSaveError(
        error.message || 'Unable to calculate allocation.'
      );
    } finally {
      setPreviewing(false);
    }
  };

  // =====================================
  // CONFIRM PRODUCTION ORDER
  // =====================================

  const confirm = async () => {
    if (!preview || submissionInFlightRef.current) return;

    submissionInFlightRef.current = true;
    try {
      setConfirming(true);
      setSaveError('');

      const signature = JSON.stringify({
        values,
        tasks: preview.tasks.map(
          ({ machineId, allocatedQuantity }) => ({
            machineId,
            allocatedQuantity,
          })
        ),
      });

      if (
        confirmationRef.current?.signature !== signature
      ) {
        confirmationRef.current = {
          signature,
          id:
            globalThis.crypto?.randomUUID?.() ||
            `${Date.now()}_${Math.random()
              .toString(36)
              .slice(2)}`,
        };
      }

      await confirmProductionOrder(
        {
          ...values,
          totalQuantity: Number(values.totalQuantity),
          estimatedTotalHours: Number(
            values.estimatedTotalHours
          ),
        },
        preview,
        confirmationRef.current.id
      );

      setNotice(
        'Production order submitted. Awaiting all assigned providers.'
      );

      setValues({ ...blankOrder });
      setPreview(null);
      confirmationRef.current = null;

    } catch (error) {
      setSaveError(
        error.message || 'Unable to confirm allocation.'
      );
    } finally {
      submissionInFlightRef.current = false;
      setConfirming(false);
    }
  };
  const unitPrice = Number(values.unitPrice) || 0;
const totalQuotationPrice =
  unitPrice * (Number(values.totalQuantity) || 0);

const allocatedQuotationPrice =
  unitPrice * (Number(preview?.allocatedQuantity) || 0);

const formatPrice = (value) =>
  `₹${Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

  // =====================================
  // RENDER
  // =====================================

  return (
    <div className="seeker-page">

      <div className="dashboard-heading">
        <div>
          <span className="eyebrow-label">
            CAPACITY PLANNING
          </span>

          <h1>Production Orders</h1>

          <p>
            Create a production requirement and review a
            transparent provider allocation.
          </p>
        </div>
      </div>

      {notice && (
        <p
          className="seeker-success-message"
          role="status"
        >
          {notice}
        </p>
      )}

      {saveError && (
        <p className="field-error" role="alert">
          {saveError}
        </p>
      )}

      {/* =====================================
          PRODUCTION REQUIREMENT FORM
      ===================================== */}

      <form
        className="provider-panel seeker-rfq-form"
        onSubmit={review}
        noValidate
      >
        <div className="seeker-form-section-heading">
          <span>01</span>

          <div>
            <h2>Production requirement</h2>

            <p>
              Allocation uses machine category, material
              support, availability and real capacity data.
            </p>
          </div>
        </div>

        <div className="seeker-form-grid">

          <Field
            label="Production Order Title"
            name="title"
            value={values.title}
            onChange={update}
            error={errors.title}
            placeholder="e.g. 1000 sensor housings"
          />

          <Field
            label="Required Machine Category"
            name="machineCategory"
            value={values.machineCategory}
            onChange={update}
            error={errors.machineCategory}
            as="select"
            options={[
              'CNC Milling',
              'CNC Turning',
              'Laser Cutting',
              'Sheet Metal',
              'Grinding',
              'Injection Moulding',
              'Other',
            ]}
          />

          <Field
            label="Required Materials"
            name="requiredMaterials"
            value={values.requiredMaterials}
            onChange={update}
            error={errors.requiredMaterials}
            placeholder="Aluminium, mild steel"
          />

          <Field
            label="Total Production Quantity"
            name="totalQuantity"
            type="number"
            min="1"
            value={values.totalQuantity}
            onChange={update}
            error={errors.totalQuantity}
          />
          <Field
  label="Price Per Unit (₹)"
  name="unitPrice"
  type="number"
  min="0"
  value={values.unitPrice}
  onChange={update}
  error={errors.unitPrice}
  placeholder="Enter price per unit"
/>


          <Field
            label="Estimated Total Production Hours"
            name="estimatedTotalHours"
            type="number"
            min="1"
            value={values.estimatedTotalHours}
            onChange={update}
            error={errors.estimatedTotalHours}
          />

          <Field
            label="Seeker Contact Number"
            name="seekerContactNumber"
            type="tel"
            value={values.seekerContactNumber}
            onChange={update}
            error={errors.seekerContactNumber}
            placeholder="e.g. +1 555 123 4567"
          />

          <Field
            label="Required Completion Deadline"
            name="deadline"
            type="date"
            min={minimumDate()}
            value={values.deadline}
            onChange={update}
            error={errors.deadline}
          />

          <Field
            label="Production Location"
            name="location"
            value={values.location}
            onChange={update}
            error={errors.location}
            placeholder="City, state, or region"
          />

          <Field
            label="Additional Requirements"
            name="additionalRequirements"
            value={values.additionalRequirements}
            onChange={update}
            placeholder="Tolerances, finish, inspection, packing"
            as="textarea"
            wide
          />

          <Field
            label="Product / Component Description"
            name="description"
            value={values.description}
            onChange={update}
            error={errors.description}
            as="textarea"
            placeholder="Describe the product, process, tolerances and finish"
            wide
          />

        </div>

        <div className="seeker-form-footer">

          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setValues({ ...blankOrder });
              setPreview(null);
              setErrors({});
              setSaveError('');
              setNotice('');
              confirmationRef.current = null;
            }}
          >
            <RotateCcw size={15} />
            Cancel
          </button>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={previewing}
          >
            {previewing
              ? 'Calculating...'
              : 'Review Allocation'}

            <ClipboardCheck size={16} />
          </button>

        </div>
      </form>

      {/* =====================================
          ALLOCATION PREVIEW
      ===================================== */}

      {preview && (
        <section className="provider-panel seeker-production-preview">

          <div className="seeker-form-section-heading">
            <span>02</span>

            <div>
              <h2>Allocation preview</h2>
              <p>Nothing is saved until you confirm.</p>
            </div>
          </div>

          <div className="seeker-allocation-summary">

            <Summary
              label="Total production quantity"
              value={preview.originalQuantity}
            />

            <Summary
  label="Price per unit"
  value={formatPrice(unitPrice)}
/>

<Summary
  label="Total Quotation Price"
  value={formatPrice(totalQuotationPrice)}
/>

<Summary
  label="Allocated Order Price"
  value={formatPrice(allocatedQuotationPrice)}
/>

            <Summary
              label="Seeker Contact Number"
              value={values.seekerContactNumber || 'Not provided'}
            />

            <Summary
              label="Delivery Date"
              value={values.deadline}
            />

            <Summary
              label="Compatible machines"
              value={allocationCandidates.length}
            />

            <Summary
              label="Allocated units"
              value={preview.allocatedQuantity}
            />

            <Summary
              label="Remaining units"
              value={preview.remainingQuantity}
            />

            <Summary
              label="Number of providers"
              value={
                preview.scheduleSummary?.numberOfProviders ?? 0
              }
            />

            <Summary
              label="Estimated production hours"
              value={
                preview.scheduleSummary
                  ?.totalEstimatedProductionHours ?? 0
              }
            />

            <Summary
              label="Projected completion"
              value={
                preview.scheduleSummary
                  ?.expectedCompletionDate || 'N/A'
              }
            />

            <Summary
              label="Deadline feasibility"
              value={
                preview.scheduleSummary?.deadlineFeasible
                  ? 'Feasible'
                  : 'At risk'
              }
            />

          </div>

          <p role="note">
            The total quotation price and contact number are shown for
            review, but the current production order submission service
            does not save these fields.
          </p>

          {preview.orderIssues?.length > 0 && (
            <ul className="field-error" role="alert">
              {preview.orderIssues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}

          {machineEvaluations.length === 0 && (
            <p>
              No machine listings were returned from
              Firestore for allocation review.
            </p>
          )}

          {machineEvaluations.length > 0 &&
            allocationCandidates.length === 0 && (
              <p className="field-error" role="status">
                No compatible machines found for your
                production requirements.

                Review "Other machines – Not eligible"
                below for the rejection reasons.
              </p>
            )}

          {/* ALLOCATED TASKS */}

          {preview.tasks.length ? (
            <>

              <div className="seeker-allocation-table">

                <div className="seeker-allocation-row seeker-allocation-head">
                  <b>Provider / machine</b>
<b>Quantity</b>
<b>Duration</b>
<b>Production Total</b>
                  <b>Target deadline</b>
                  <b>Reason</b>
                </div>

                {preview.tasks.map((task) => (
                  <div
                    className="seeker-allocation-row"
                    key={task.machineId}
                  >
                    <span>
                      <strong>{task.providerName}</strong>

                      <small>
                        {task.providerCompanyName || 'Provider'}
                        {' · '}
                        {task.machineName}
                      </small>
                    </span>

                    <span>{task.allocatedQuantity}</span>
                    <span>
  {formatPrice(unitPrice * task.allocatedQuantity)}
</span>

                    <span>
                      {task.estimatedHours} hours
                    </span>

                    <span>
                      {task.suggestedCompletionDate}
                    </span>

                    <span>{task.matchingReason}</span>
                  </div>
                ))}

              </div>

              {/* INTELLIGENT SCHEDULE */}

              <section className="seeker-intelligent-schedule">

                <div className="seeker-schedule-heading">
                  <h3>Intelligent Production Schedule</h3>

                  <span
                    className={
                      preview.scheduleSummary?.deadlineFeasible
                        ? 'schedule-feasible'
                        : 'schedule-risk'
                    }
                  >
                    {preview.scheduleSummary?.deadlineFeasible
                      ? 'Deadline feasible'
                      : 'Deadline at risk'}
                  </span>
                </div>

                <div className="seeker-schedule-cards">

                  {preview.tasks.map((task) => (
                    <article
                      className="seeker-schedule-card"
                      key={`schedule-${task.machineId}`}
                    >

                      <div>
                        <strong>{task.providerName}</strong>

                        <small>
                          {task.providerCompanyName || 'Provider'}
                          {' · '}
                          {task.machineName}
                        </small>
                      </div>

                      <dl>

                        <div>
                          <dt>Allocated quantity</dt>
                          <dd>{task.allocatedQuantity}</dd>
                        </div>

                        <div>
                          <dt>Available machine capacity</dt>
                          <dd>{task.availableCapacity} units</dd>
                        </div>

                        <div>
                          <dt>Production capacity</dt>
                          <dd>
                            {task.productionCapacityPerHour || 0}
                            {' '}units/hour
                          </dd>
                        </div>

                        <div>
                          <dt>Estimated duration</dt>
                          <dd>
                            {task.estimatedProductionHours} hours
                          </dd>
                        </div>

                        <div>
                          <dt>Suggested start</dt>
                          <dd>
                            {task.scheduledStartDate || 'Not available'}
                          </dd>
                        </div>

                        <div>
                          <dt>Completion</dt>
                          <dd>
                            {task.scheduledCompletionDate || 'Not available'}
                          </dd>
                        </div>

                        <div>
                          <dt>Working days</dt>
                          <dd>
                            {task.scheduledWorkingDays?.join(', ') || 'None'}
                          </dd>
                        </div>

                        <div>
                          <dt>Scheduled hours</dt>
                          <dd>
                            {task.scheduledWorkingHours || 0} hours
                          </dd>
                        </div>

                        <div>
                          <dt>Deadline feasibility</dt>
                          <dd>
                            {task.deadlineFeasible
                              ? 'Deadline feasible'
                              : 'Deadline infeasible'}
                          </dd>
                        </div>

                      </dl>

                      <p>{task.schedulingReason}</p>

                      {task.scheduledHours?.length > 0 && (
                        <div
                          className="seeker-schedule-timeline"
                          aria-label={`Schedule timeline for ${task.machineName}`}
                        >
                          {task.scheduledHours.map((session) => (
                            <div
                              key={`${task.machineId}-${session.date}`}
                            >
                              <span>{session.date}</span>
                              <strong>{session.hours} h</strong>
                            </div>
                          ))}
                        </div>
                      )}

                    </article>
                  ))}

                </div>
              </section>

            </>
          ) : allocationCandidates.length > 0 && (
            <p className="field-error">
              Compatible machines were found, but no
              quantity could currently be allocated.

              The remaining quantity is {preview.remainingQuantity}.
            </p>
          )}

          {/* COMPATIBLE MACHINES */}

          {allocationCandidates.length > 0 && (
            <div className="seeker-machine-evaluations">

              <h3>
                Compatible allocation candidates
                ({allocationCandidates.length})
              </h3>

              {allocationCandidates.map((evaluation) => (
                <article key={evaluation.machine.id}>

                  <strong>
                    {evaluation.machine.name || 'Unnamed machine'}
                  </strong>

                  <small>
                    {evaluation.machine.providerCompanyName ||
                      evaluation.machine.providerName ||
                      'Provider'}
                    {' · '}
                    {evaluation.machine.category || 'No category'}
                  </small>

                  <p>{evaluation.matchingReason}</p>

                  <dl>

                    <div>
                      <dt>Supported materials</dt>
                      <dd>
                        {Array.isArray(evaluation.machine.materials)
                          ? evaluation.machine.materials.join(', ')
                          : String(
                              evaluation.machine.materials ||
                              'Not specified'
                            )}
                      </dd>
                    </div>

                    <div>
                      <dt>Available production capacity</dt>
                      <dd>{evaluation.availableCapacity} units</dd>
                    </div>

                    <div>
                      <dt>Production capacity</dt>
                      <dd>
                        {evaluation.machine.productionCapacityPerHour}
                        {' '}units/hour
                      </dd>
                    </div>

                    <div>
                      <dt>Allocated quantity</dt>
                      <dd>
                        {allocatedTasksByMachine.get(
                          evaluation.machine.id
                        )?.allocatedQuantity ?? 0} units
                      </dd>
                    </div>

                    <div>
                      <dt>Estimated production hours</dt>
                      <dd>
                        {allocatedTasksByMachine.has(
                          evaluation.machine.id
                        )
                          ? `${
                              allocatedTasksByMachine.get(
                                evaluation.machine.id
                              ).estimatedProductionHours
                            } hours`
                          : 'Not allocated'}
                      </dd>
                    </div>

                    <div>
                      <dt>Estimated completion</dt>
                      <dd>
                        {allocatedTasksByMachine.get(
                          evaluation.machine.id
                        )?.scheduledCompletionDate || 'Not allocated'}
                      </dd>
                    </div>

                    <div>
                      <dt>Availability status</dt>
                      <dd>
                        {evaluation.machine.availabilityStatus ||
                          evaluation.machine.availability ||
                          'Available'}
                      </dd>
                    </div>

                  </dl>

                  <small>
                    Available capacity:{' '}
                    {evaluation.availableCapacity == null
                      ? 'Unknown — machine throughput or working hours are missing.'
                      : `${evaluation.availableCapacity} units`}
                  </small>

                  {evaluation.availableCapacity != null && (
                    <small>
                      Capacity check: {evaluation.totalCapacity}
                      {' '}total units; {evaluation.reservedUnits}
                      {' '}reserved units and {evaluation.reservedHours}
                      {' '}reserved hours; {evaluation.remainingCapacityByHours}
                      {' '}units remain by hours and {evaluation.remainingCapacityByUnits}
                      {' '}by units.
                    </small>
                  )}

                  <small>
                    {evaluation.eligible
                      ? evaluation.capacityUnknown
                        ? 'Compatible listing; capacity update needed before allocation.'
                        : 'Eligible for allocation.'
                      : 'Not eligible for this order.'}
                  </small>

                </article>
              ))}

            </div>
          )}

          {/* REJECTED MACHINES */}

          {rejectedEvaluations.length > 0 && (
            <div className="seeker-machine-evaluations">

              <h3>
                Other machines – Not eligible
                ({rejectedEvaluations.length})
              </h3>

              <p>
                These marketplace listings are excluded
                from allocation candidates.
              </p>

              {rejectedEvaluations.map((evaluation) => (
                <article key={evaluation.machine.id}>

                  <strong>
                    {evaluation.machine.name || 'Unnamed machine'}
                  </strong>

                  <small>
                    {evaluation.machine.providerCompanyName ||
                      evaluation.machine.providerName ||
                      'Provider'}
                    {' · '}
                    {evaluation.machine.category || 'No category'}
                  </small>

                  <p>
                    {evaluation.rejectionReasons?.join(' ') ||
                      evaluation.matchingReason ||
                      'Machine is not eligible for this order.'}
                  </p>

                  <small>
                    Available capacity:{' '}
                    {evaluation.availableCapacity == null
                      ? 'Unknown — production capacity or working hours are missing.'
                      : `${evaluation.availableCapacity} units`}
                  </small>

                  {evaluation.availableCapacity != null && (
                    <small>
                      Capacity check: {evaluation.totalCapacity}
                      {' '}total units; {evaluation.reservedUnits}
                      {' '}reserved units and {evaluation.reservedHours}
                      {' '}reserved hours; {evaluation.remainingCapacityByHours}
                      {' '}units remain by hours and {evaluation.remainingCapacityByUnits}
                      {' '}by units.
                    </small>
                  )}

                </article>
              ))}

            </div>
          )}

          {/* CONFIRMATION BUTTONS */}

          <div className="seeker-form-footer">

            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setPreview(null)}
            >
              Cancel
            </button>

            <button
              type="button"
              className="btn btn-primary"
              disabled={
                confirming ||
                !preview.tasks.length ||
                preview.allocatedQuantity <= 0
              }
              onClick={confirm}
            >
              {confirming
                ? 'Submitting...'
                : 'Submit for Provider Acceptance'}
            </button>

          </div>

        </section>
      )}

      {/* =====================================
          EXISTING PRODUCTION ORDERS
      ===================================== */}

      <section className="provider-panel seeker-production-list">

        <div className="seeker-form-section-heading">
          <span>03</span>

          <div>
            <h2>Existing production orders</h2>
            <p>Your confirmed allocations.</p>
          </div>
        </div>

        {loadingOrders ? (
          <p>Loading production orders...</p>
        ) : orders.length === 0 ? (
          <p>No production orders have been confirmed yet.</p>
        ) : (

          <div className="seeker-production-orders">

            {orders.map((order) => {

              const tasks = orderTasks.filter(
                (task) => task.orderId === order.id
              );

              const totalAllocated = tasks.reduce(
                (sum, task) =>
                  sum + Number(task.allocatedQuantity || 0),
                0
              );

              const totalCompleted = tasks.reduce(
                (sum, task) =>
                  sum + Number(task.completedQuantity || 0),
                0
              );

              const overallProgress = totalAllocated
                ? Math.min(
                    100,
                    (totalCompleted / totalAllocated) * 100
                  )
                : 0;

              return (
                <article
                  key={order.id}
                  className="seeker-production-order"
                >

                  <div>
                    <strong>{order.title}</strong>
                    <small>{order.id}</small>
                  </div>

                  <span>Status: {order.status}</span>

                  <span>
                    Allocated: {order.allocatedQuantity}/
                    {order.totalQuantity}
                  </span>

                  <span>
                    Remaining: {order.remainingQuantity}
                  </span>

                  <span>
                    Overall progress: {overallProgress.toFixed(1)}%
                  </span>

                  <span>Deadline: {order.deadline}</span>

                  {tasks.length > 0 && (
                    <div className="seeker-task-status-list">

                      {tasks.map((task) => (
                        <div key={task.id}>

                          <strong>
                            {task.machineName || task.machineId}
                          </strong>

                          <span>{task.providerUid}</span>

                          <span>Task: {task.status}</span>

                          <span>
                            Booking: {task.bookingId ||
                              task.bookingStatus ||
                              'Not created'}
                          </span>

                          <span>
                            Completed: {task.completedQuantity || 0}/
                            {task.allocatedQuantity}
                          </span>

                        </div>
                      ))}

                    </div>
                  )}

                </article>
              );
            })}

          </div>
        )}

      </section>

    </div>
  );
}

// =====================================
// SUMMARY COMPONENT
// =====================================

function Summary({ label, value }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

// =====================================
// REUSABLE FORM FIELD
// =====================================

function Field({
  label,
  name,
  value,
  onChange,
  error,
  type = 'text',
  placeholder,
  as,
  options = [],
  min,
  step,
  wide,
}) {
  const id = `production-${name}`;

  return (
    <label
      className={`field-group seeker-field ${
        wide ? 'seeker-field-wide' : ''
      }`}
      htmlFor={id}
    >

      <span>{label}</span>

      {as === 'textarea' ? (

        <textarea
          id={id}
          name={name}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          rows="4"
        />

      ) : as === 'select' ? (

        <select
          id={id}
          name={name}
          value={value}
          onChange={onChange}
        >
          <option value="">Choose category</option>

          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>

      ) : (

        <input
          id={id}
          name={name}
          type={type}
          min={min}
          step={step}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
        />

      )}

      {error && (
        <small className="field-error">
          {error}
        </small>
      )}

    </label>
  );
}

export default ProductionOrders;
