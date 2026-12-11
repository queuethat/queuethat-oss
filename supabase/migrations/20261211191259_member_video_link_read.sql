-- #277 part 2: owners set each team member's meeting link in Team settings, so the link must be
-- readable back. RLS already limits memberships rows to the member's own row and, for admins and
-- owners, the whole org; only owners may update it (memberships_update, grant from the part 1 migration).
grant select (video_link) on app.memberships to authenticated;
