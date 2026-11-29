import { Card, PageHeader } from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from '../../../lib/translation.tsx';
import { HelpArticles } from './HelpArticles.tsx';

/** `/admin/help`: the self-serve help articles, for every member. */
export function HelpPage() {
  const { t } = useTranslation('admin-support');
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 pb-8">
      <PageHeader title={t('help.page')} />
      <Card>
        <Link to="/staff/welcome" className="font-medium underline">
          {t('help.welcome')}
        </Link>
        <p className="text-muted">{t('help.welcomeHint')}</p>
      </Card>
      <HelpArticles />
    </div>
  );
}
