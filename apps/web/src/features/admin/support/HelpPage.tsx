import { Card, LinkButton, PageHeader } from '@qm/ui';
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
        <LinkButton variant="secondary" render={(p) => <Link to="/staff/welcome" {...p} />}>
          {t('help.welcome')}
        </LinkButton>
        <p className="text-muted">{t('help.welcomeHint')}</p>
      </Card>
      <HelpArticles />
    </div>
  );
}
