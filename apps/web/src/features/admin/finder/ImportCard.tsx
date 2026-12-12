import { Badge, Button, Card, Input } from '@qm/ui';
import { useState, type ChangeEvent } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import { timeZones } from '../../onboarding/api.ts';
import { useApplyImport, type FinderLocation, type ImportResult } from './api.ts';
import { CSV_TEMPLATE, MAX_ROWS, planImport, type Plan } from './csv.ts';

/**
 * Bulk add or update locations from a CSV file (#140): choose a file, check the dry run row by row,
 * then apply. Rows are matched to existing locations by slug; nothing is ever deleted.
 */
export function ImportCard({ orgId, locations }: { orgId: string; locations: FinderLocation[] }) {
  const { t } = useTranslation('admin');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [results, setResults] = useState<ImportResult[] | null>(null);
  const apply = useApplyImport(orgId);

  const onPick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    setResults(null);
    apply.reset();
    if (!file) return setPlan(null);
    setPlan(planImport(await file.text(), locations, timeZones()));
  };
  const runnable = plan?.ok ? plan.rows.filter((r) => r.action !== 'error') : [];
  const failed = results?.filter((r) => !r.ok) ?? [];

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{t('finder.import.title')}</h2>
      <p className="text-muted">{t('finder.import.explain', { max: MAX_ROWS })}</p>
      <a
        className="self-start font-medium underline"
        download="locations.csv"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(CSV_TEMPLATE)}`}
      >
        {t('finder.import.template')}
      </a>
      <Input
        label={t('finder.import.choose')}
        type="file"
        accept=".csv,text/csv"
        onChange={(event) => void onPick(event)}
      />
      {plan && !plan.ok ? (
        <p role="alert" className="font-medium text-danger-strong">
          {t(`finder.import.fileError.${plan.error}`, { detail: plan.detail ?? '', max: MAX_ROWS })}
        </p>
      ) : null}
      {plan?.ok ? (
        <>
          <p role="status">
            {t('finder.import.summary', {
              create: plan.rows.filter((r) => r.action === 'create').length,
              update: plan.rows.filter((r) => r.action === 'update').length,
              errors: plan.rows.filter((r) => r.action === 'error').length,
            })}
          </p>
          <ul className="flex flex-col gap-2" data-testid="import-plan">
            {plan.rows.map((row) => (
              <li key={row.line} className="flex flex-wrap items-center gap-2">
                <Badge
                  tone={
                    row.action === 'error' ? 'danger' : row.action === 'create' ? 'success' : 'info'
                  }
                >
                  {t(`finder.import.action.${row.action}`)}
                </Badge>
                <span>
                  {t('finder.import.line', { line: row.line, name: row.values.name || '—' })}
                </span>
                {row.errors.map((e) => (
                  <span key={e} className="text-danger-strong">
                    {t(`finder.import.rowError.${e}`)}
                  </span>
                ))}
              </li>
            ))}
          </ul>
          {results ? null : (
            <Button
              disabled={runnable.length === 0 || apply.isPending}
              onClick={() => apply.mutate(plan.rows, { onSuccess: setResults })}
            >
              {t('finder.import.apply', { count: runnable.length })}
            </Button>
          )}
        </>
      ) : null}
      {results ? (
        <div role="status" className="flex flex-col gap-1">
          <p className="font-medium">
            {t('finder.import.done', { ok: results.length - failed.length, failed: failed.length })}
          </p>
          {failed.map((r) => (
            <p key={r.line} className="text-danger-strong">
              {t('finder.import.failedLine', {
                line: r.line,
                reason: t(
                  `finder.import.applyError.${r.error === 'limitReached' || r.error === 'slug_taken' || r.error === 'invalid_timezone' ? r.error : 'other'}`,
                ),
              })}
            </p>
          ))}
        </div>
      ) : null}
      {apply.isError ? (
        <p role="alert" className="font-medium text-danger-strong">
          {t('finder.listedFailed')}
        </p>
      ) : null}
    </Card>
  );
}
