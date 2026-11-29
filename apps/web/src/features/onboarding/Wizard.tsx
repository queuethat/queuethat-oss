import { Button, Card, Disclosure, Input, Spinner, Stepper } from '@qm/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from '../../lib/translation.tsx';
import { PlanGateNotice } from '../admin/PlanGateNotice.tsx';
import { useSession } from '../auth/api.ts';
import {
  browserTimeZone,
  queueLimitQuery,
  SetupError,
  timeZones,
  unfinishedSetupQuery,
  useSetUpBusiness,
  useUpdateBusiness,
  type BusinessSetup,
  type Created,
} from './api.ts';
import type { ProviderSetup } from './templates.tsx';
import { JoinAddressField, useJoinAddress } from './JoinAddress.tsx';
import { LineLive } from './LineLive.tsx';
import { CatalogPicker } from './catalog/CatalogPicker.tsx';
import type { CatalogEntry } from './catalog/api.ts';
import {
  allNamed,
  defaultProviders,
  fitToLimit,
  ProviderFields,
} from './providers/ProviderFields.tsx';
import { clearDraft, loadDraft, saveDraft } from './draft.ts';

const STEPS = 3;

type T = TFunction<'onboarding'>;

/** "3 barbers, 6 services": what the owner just made, in their words, not table counts. */
function summarise(t: T, entry: CatalogEntry, providers: ProviderSetup | null): string {
  const services = new Set(entry.queues.flatMap((q) => q.services.map((s) => s.name))).size;
  return providers && entry.providers
    ? t('live.summaryProviders', {
        count: providers.names.length,
        noun: entry.providers.noun,
        services,
      })
    : t('live.summaryQueues', { count: entry.queues.length, services });
}

/**
 * Three short steps from a new account to a business with a working queue (A3, #43). An owner who
 * made the business but no queue (a refused template, a closed tab) comes back to the last step
 * with the business already there, never to an empty console.
 */
export function Wizard() {
  const { t } = useTranslation('onboarding');
  const userId = useSession().data?.user.id ?? '';
  const unfinished = useQuery({ ...unfinishedSetupQuery(userId), enabled: !!userId });
  if (unfinished.isPending) return <Spinner label={t('working')} className="mx-auto my-16" />;
  return <WizardBody resume={unfinished.data ?? null} />;
}

function WizardBody({ resume }: { resume: Created | null }) {
  const { t } = useTranslation('onboarding');
  const setUp = useSetUpBusiness();
  const updateBusiness = useUpdateBusiness();
  const queryClient = useQueryClient();
  // A reload mid-wizard resumes from what was typed (O-5, #65).
  const [draft] = useState(loadDraft);
  const [step, setStep] = useState(resume ? STEPS : (draft?.step ?? 1));
  const [zones] = useState(timeZones);
  const [setup, setSetup] = useState<BusinessSetup>(
    () =>
      draft?.setup ?? {
        businessName: '',
        ownerName: '',
        locationName: '',
        address: '',
        timeZone: browserTimeZone(),
        queueName: t('queue.defaultName'),
        serviceName: t('queue.defaultService'),
        expectedMinutes: 10,
        templateKey: null,
      },
  );
  // The queue form under "Start blank" is closed unless the owner opens it; open means no template.
  const [blank, setBlank] = useState(draft?.blank ?? false);
  const [template, setTemplate] = useState<CatalogEntry | null>(null);
  const [created, setCreated] = useState<Created | null>(resume);
  // The queues the plan allows at one location: read once the business exists, or taken from the
  // database's refusal. The shared line and the people count are cut down to fit it.
  const [refusedLimit, setRefusedLimit] = useState<number | null>(null);
  const planLimit = useQuery({ ...queueLimitQuery(created?.orgId ?? ''), enabled: !!created });
  const limit = planLimit.data ?? refusedLimit;
  const [tooBig, setTooBig] = useState(false);
  // Without a saved draft a reload has nothing to show in steps 1 and 2, so there is no going back.
  // `resume` changes once this very wizard creates the business, so only the first render counts.
  const [resumed] = useState(resume !== null);
  const backable = !resumed || !!draft;
  const providerSetup = setup.providers
    ? limit === null
      ? setup.providers
      : fitToLimit(setup.providers, limit)
    : null;
  const [finished, setFinished] = useState<{ created: Created; summary: string | null } | null>(
    null,
  );
  const [unnamed, setUnnamed] = useState(false);
  useEffect(() => {
    if (!finished) saveDraft({ step, setup, blank });
  }, [finished, step, setup, blank]);
  const heading = useRef<HTMLLegendElement>(null);
  // Focus follows the step so keyboard and screen-reader users land on its heading.
  useEffect(() => {
    if (step > 1) heading.current?.focus();
  }, [step]);

  const join = useJoinAddress(setup.locationName, setup.businessName, setup.slug);

  const field = (key: Exclude<keyof BusinessSetup, 'templateKey' | 'providers' | 'slug'>) => ({
    value: String(setup[key] ?? ''),
    onChange: (event: { target: { value: string } }) =>
      setSetup((s) => ({
        ...s,
        [key]: key === 'expectedMinutes' ? Number(event.target.value) : event.target.value,
      })),
  });

  const fields = {
    businessName: field('businessName'),
    ownerName: field('ownerName'),
    locationName: field('locationName'),
    address: field('address'),
    timeZone: field('timeZone'),
    queueName: field('queueName'),
    serviceName: field('serviceName'),
    expectedMinutes: field('expectedMinutes'),
  };

  const stepError = setUp.error ?? updateBusiness.error;
  const failure = stepError instanceof SetupError ? stepError.code : stepError ? 'unknown' : null;
  const known = ['invalid_timezone', 'invalid_input', 'slug_taken', 'permission_denied'];
  const zoneInvalid = step === 2 && !zones.includes(setup.timeZone);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (zoneInvalid || (step === 2 && !created && join.taken)) return;
    if (step === 2 && created) {
      // Back came here: edit the business that exists rather than make another.
      return updateBusiness.mutate({ created, setup }, { onSuccess: () => setStep(3) });
    }
    if (step === 2) {
      // The business exists from here, so step 3 reads its plan's queue limit and the owner is
      // never refused after pressing the last button.
      const address = join.address ?? undefined;
      return setUp.mutate(
        { setup: { ...setup, slug: address }, resume: null, createOnly: true },
        {
          onSuccess: (done) => {
            setCreated(done);
            setStep(3);
          },
          onError: (error) => {
            if (error instanceof SetupError) setCreated(error.created);
            if (error instanceof SetupError && error.code === 'slug_taken')
              void queryClient.invalidateQueries({ queryKey: ['onboarding', 'suggest-slug'] });
          },
        },
      );
    }
    if (step < STEPS) return setStep(step + 1);
    const useTemplate = !blank && template !== null;
    const providers = useTemplate ? providerSetup : null;
    // A template with a fixed set of lines must fit the plan; "Start blank" always does (one line).
    const fixed = useTemplate && !providers ? template.queues.length : 0;
    if (limit !== null && fixed > limit) return setTooBig(true);
    setTooBig(false);
    // Every line shown is named; whitespace does not count as a name.
    if (providers && !allNamed(providers)) return setUnnamed(true);
    setUnnamed(false);
    const final: BusinessSetup = {
      ...setup,
      // What the owner saw is what gets printed: their address, else the shown suggestion.
      slug: join.address ?? undefined,
      templateKey: useTemplate ? template.key : null,
      providers: providers && { ...providers, names: providers.names.map((n) => n.trim()) },
    };
    setUp.mutate(
      { setup: final, resume: created },
      {
        onSuccess: (done) => {
          clearDraft();
          setFinished({
            created: done,
            summary: useTemplate ? summarise(t, template, providers) : null,
          });
        },
        onError: (error) => {
          if (error instanceof SetupError) setCreated(error.created);
          if (error instanceof SetupError && error.code === 'plan_limit_reached')
            setRefusedLimit(error.limit ?? null);
          // Someone took the address since it was shown: back to the step that chooses it.
          if (error instanceof SetupError && error.code === 'slug_taken') {
            setStep(2);
            void queryClient.invalidateQueries({ queryKey: ['onboarding', 'suggest-slug'] });
          }
        },
      },
    );
  };

  if (finished) return <LineLive created={finished.created} summary={finished.summary} />;

  return (
    <Card className="mx-auto mt-8 flex max-w-lg flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <Stepper
        label={t('steps.label')}
        steps={[t('steps.business'), t('steps.location'), t('steps.queue')]}
        current={step - 1}
      />
      {failure === 'plan_limit_reached' || tooBig ? (
        <div className="flex flex-col gap-2">
          {tooBig && template ? (
            <p role="alert" className="font-medium text-danger-strong">
              {t('errors.templateTooBig', { count: template.queues.length, limit })}
            </p>
          ) : (
            <PlanGateNotice feature="queues" limit={limit ?? undefined} />
          )}
          <p>{t('errors.planLimitHint')}</p>
        </div>
      ) : (
        <p role="alert" className="font-medium text-danger-strong empty:hidden">
          {unnamed
            ? t('errors.unnamed')
            : failure
              ? t(`errors.${known.includes(failure) ? failure : 'unknown'}` as 'errors.unknown')
              : null}
        </p>
      )}
      {created && step === STEPS ? <p>{t('queue.resume')}</p> : null}
      <form className="flex flex-col gap-4" onSubmit={submit}>
        {step === 1 ? (
          <fieldset className="flex flex-col gap-4">
            <legend ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
              {t('business.heading')}
            </legend>
            <Input
              label={t('business.name')}
              hint={t('business.nameHint')}
              required
              maxLength={120}
              autoComplete="organization"
              {...fields.businessName}
            />
            <Input
              label={t('business.ownerName')}
              hint={t('business.ownerNameHint')}
              maxLength={80}
              autoComplete="name"
              {...fields.ownerName}
            />
          </fieldset>
        ) : null}
        {step === 2 ? (
          <fieldset className="flex flex-col gap-4">
            <legend ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
              {t('location.heading')}
            </legend>
            <Input
              label={t('location.name')}
              hint={t('location.nameHint')}
              required
              maxLength={120}
              {...fields.locationName}
            />
            {created ? (
              <Input
                label={t('location.slug')}
                hint={t('location.slugFixed')}
                readOnly
                value={created.slug ?? setup.slug ?? ''}
              />
            ) : (
              <JoinAddressField
                join={join}
                wanted={setup.slug}
                onWanted={(slug) => setSetup((s) => ({ ...s, slug }))}
              />
            )}
            <Input
              label={t('location.address')}
              hint={t('location.addressHint')}
              autoComplete="street-address"
              {...fields.address}
            />
            <Input
              label={t('location.timeZone')}
              hint={t('location.timeZoneHint')}
              list="time-zones"
              required
              error={zoneInvalid && setup.timeZone ? t('errors.invalid_timezone') : undefined}
              {...fields.timeZone}
            />
            <datalist id="time-zones">
              {zones.map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
          </fieldset>
        ) : null}
        {step === 3 ? (
          <fieldset className="flex flex-col gap-4">
            <legend ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
              {t('queue.heading')}
            </legend>
            {/* Stays mounted while blank is open so the pick and typed names survive closing it. */}
            <div hidden={blank} className="flex flex-col gap-4">
              <CatalogPicker
                select
                chosen={null}
                initialKey={draft?.setup.templateKey ?? null}
                hint={setup.businessName}
                busy={setUp.isPending}
                onStartBlank={() => setBlank(true)}
                onUse={(entry) => {
                  setTemplate(entry);
                  // No match leaves the last pick alone; a restored draft keeps its typed names.
                  if (entry)
                    setSetup((s) =>
                      s.templateKey === entry.key
                        ? s
                        : {
                            ...s,
                            templateKey: entry.key,
                            providers: entry.providers ? defaultProviders(entry.providers) : null,
                          },
                    );
                }}
              />
              {!blank && template?.providers && providerSetup ? (
                <ProviderFields
                  noun={template.providers.noun}
                  value={providerSetup}
                  limit={limit}
                  onChange={(providers) => setSetup((s) => ({ ...s, providers }))}
                />
              ) : null}
            </div>
            <Disclosure title={t('catalog.startBlank')} open={blank} onOpenChange={setBlank}>
              <p>{t('queue.intro')}</p>
              <Input label={t('queue.name')} required maxLength={80} {...fields.queueName} />
              <Input label={t('queue.service')} required maxLength={80} {...fields.serviceName} />
              <Input
                label={t('queue.minutes')}
                type="number"
                inputMode="numeric"
                min={1}
                max={600}
                required
                {...fields.expectedMinutes}
              />
            </Disclosure>
          </fieldset>
        ) : null}
        <div className="flex justify-between gap-4">
          {step > 1 && backable ? (
            <Button
              variant="secondary"
              onClick={() => setStep(step - 1)}
              disabled={setUp.isPending || updateBusiness.isPending}
            >
              {t('back')}
            </Button>
          ) : (
            <span />
          )}
          <Button
            type="submit"
            loading={setUp.isPending || updateBusiness.isPending}
            loadingLabel={t('working')}
          >
            {step < STEPS ? t('next') : t('finish')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
