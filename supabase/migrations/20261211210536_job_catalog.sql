-- #274: pharmacy, device repair, auto repair and pet grooming gain a drop-off and pickup line. A template
-- queue may say "kind": "jobs"; the setup creates it as a jobs line, whose drop-off service is not
-- bookable. Published versions are immutable, so each template is a new row.
-- Files: supabase/catalog/{pharmacy,device_repair,auto_repair,pet_groomer}.json.
insert into app.template_catalog (key, version, payload, tier, mode, health_tagged) values
  ('pharmacy', 2, $catalog${"key":"pharmacy","version":2,"tier":1,"mode":"walk_in","health_tagged":true,"name":{"en":"Pharmacy counter","es":"Mostrador de farmacia"},"description":{"en":"Pick-ups, drop-offs and pharmacist questions in one line. Ticket numbers only on screens, and no medicine names anywhere.","es":"Recogidas, entregas de recetas y consultas al farmacéutico en una sola fila. Solo números en las pantallas y ningún nombre de medicamento."},"keywords":{"en":["pharmacy","drugstore","pharmacist","prescription pick-up","chemist"],"es":["farmacia","farmacéutico","recoger receta","droguería","botica"]},"queues":[{"name":{"en":"Pharmacy","es":"Farmacia"},"prefix":"R","show_eta":true,"services":[{"name":{"en":"Pick up","es":"Recoger"},"minutes":5},{"name":{"en":"Drop off a prescription","es":"Entregar una receta"},"minutes":10},{"name":{"en":"Talk to the pharmacist","es":"Hablar con el farmacéutico"},"minutes":10},{"name":{"en":"Vaccination","es":"Vacunación"},"minutes":15}]},{"name":{"en":"Orders to collect","es":"Pedidos por recoger"},"prefix":"J","show_eta":false,"kind":"jobs","services":[{"name":{"en":"Drop-off","es":"Entrega"},"minutes":10,"bookable":false}]}],"resources":[{"label":{"en":"Pick-up counter","es":"Mostrador de recogida"},"kind":"counter"},{"label":{"en":"Consultation room","es":"Sala de consulta"},"kind":"room"}],"form":{"name":{"en":"Before you wait","es":"Antes de esperar"},"fields":[{"key":"for_someone_else","type":"yes_no","label":{"en":"Are you here for someone else?","es":"¿Vienes de parte de otra persona?"},"sensitivity":"normal"}]}}$catalog$::jsonb, 1, 'walk_in', true),
  ('device_repair', 2, $catalog${"key":"device_repair","version":2,"tier":1,"mode":"both","health_tagged":false,"name":{"en":"Phone and computer repair","es":"Reparación de celulares y computadoras"},"description":{"en":"Screen, battery and repair drop-offs plus pick-ups, walk-in or booked, with two repair desks.","es":"Entregas para reparación de pantallas, baterías y más, y recogidas, con cita o sin cita, con dos mostradores."},"keywords":{"en":["phone repair","computer repair","screen repair","laptop","tablet","electronics"],"es":["reparación de celulares","reparación de computadoras","pantalla","laptop","tableta","electrónica"]},"queues":[{"name":{"en":"Repair desk","es":"Mostrador de reparación"},"prefix":"R","show_eta":true,"services":[{"name":{"en":"Screen repair","es":"Reparación de pantalla"},"minutes":45},{"name":{"en":"Battery replacement","es":"Cambio de batería"},"minutes":30},{"name":{"en":"Diagnosis","es":"Diagnóstico"},"minutes":15},{"name":{"en":"Drop off a repair","es":"Dejar un equipo para reparar"},"minutes":10},{"name":{"en":"Pick up a repair","es":"Recoger un equipo reparado"},"minutes":5}]},{"name":{"en":"Repairs in progress","es":"Reparaciones en curso"},"prefix":"J","show_eta":false,"kind":"jobs","services":[{"name":{"en":"Drop-off","es":"Entrega"},"minutes":10,"bookable":false}]}],"resources":[{"label":{"en":"Repair desk 1","es":"Mostrador 1"},"kind":"desk"},{"label":{"en":"Repair desk 2","es":"Mostrador 2"},"kind":"desk"}],"form":{"name":{"en":"About your device","es":"Sobre tu equipo"},"fields":[{"key":"device","type":"short_text","required":true,"label":{"en":"Device and model","es":"Equipo y modelo"},"help":{"en":"For example \"iPhone 13\" or \"Dell laptop\".","es":"Por ejemplo \"iPhone 13\" o \"laptop Dell\"."},"sensitivity":"normal"},{"key":"issue","type":"short_text","required":true,"label":{"en":"What's wrong with it?","es":"¿Qué le pasa?"},"help":{"en":"For example \"cracked screen\". Please don't share passcodes here.","es":"Por ejemplo \"pantalla rota\". No compartas contraseñas aquí."},"sensitivity":"normal"}]},"booking":{"slot_minutes":15,"buffer_after_minutes":5,"min_notice_minutes":60,"max_days_ahead":30}}$catalog$::jsonb, 1, 'both', false),
  ('auto_repair', 3, $catalog${"key":"auto_repair","version":3,"tier":1,"mode":"both","health_tagged":false,"name":{"en":"Auto repair and tires","es":"Taller mecánico y llantas"},"description":{"en":"Oil changes, tire work and repairs, walk-in or booked, with a line per service bay.","es":"Cambios de aceite, llantas y reparaciones, con cita o sin cita, con una fila por bahía de servicio."},"keywords":{"en":["auto repair","mechanic","garage","tires","tyres","oil change","car service"],"es":["taller mecánico","mecánico","llantas","neumáticos","cambio de aceite","servicio de auto"]},"queues":[{"name":{"en":"Service desk","es":"Recepción de servicio"},"prefix":"A","show_eta":true,"services":[{"name":{"en":"Oil change","es":"Cambio de aceite"},"minutes":30},{"name":{"en":"Tire change or swap","es":"Cambio de llantas"},"minutes":45},{"name":{"en":"Flat tire repair","es":"Reparación de pinchazo"},"minutes":30},{"name":{"en":"Inspection or diagnosis","es":"Revisión o diagnóstico"},"minutes":60},{"name":{"en":"Brake check","es":"Revisión de frenos"},"minutes":45},{"name":{"en":"Battery check or replacement","es":"Revisión o cambio de batería"},"minutes":20}]},{"name":{"en":"Vehicles in service","es":"Vehículos en servicio"},"prefix":"J","show_eta":false,"kind":"jobs","services":[{"name":{"en":"Drop-off","es":"Entrega"},"minutes":10,"bookable":false}]}],"resources":[{"label":{"en":"Bay 1","es":"Bahía 1"},"kind":"counter"},{"label":{"en":"Bay 2","es":"Bahía 2"},"kind":"counter"},{"label":{"en":"Bay 3","es":"Bahía 3"},"kind":"counter"}],"form":{"name":{"en":"About your vehicle","es":"Sobre tu vehículo"},"fields":[{"key":"vehicle","type":"short_text","required":true,"label":{"en":"Vehicle make and model","es":"Marca y modelo del vehículo"},"help":{"en":"For example \"Toyota Corolla 2018\".","es":"Por ejemplo \"Toyota Corolla 2018\"."},"sensitivity":"normal"},{"key":"plate","type":"short_text","label":{"en":"Licence plate","es":"Placa"},"sensitivity":"personal"},{"key":"issue","type":"short_text","label":{"en":"What do you need?","es":"¿Qué necesitas?"},"help":{"en":"For example \"squeaky brakes\" or \"winter tires on\".","es":"Por ejemplo \"los frenos rechinan\" o \"poner llantas de invierno\"."},"sensitivity":"normal"}]},"booking":{"slot_minutes":30,"buffer_after_minutes":15,"min_notice_minutes":120,"max_days_ahead":30},"status_labels":{"called":{"en":"Your car is ready","es":"Su coche está listo"},"serving":{"en":"Being worked on","es":"En servicio"},"served":{"en":"Picked up","es":"Entregado"}}}$catalog$::jsonb, 1, 'both', false),
  ('pet_groomer', 2, $catalog${"key":"pet_groomer","version":2,"tier":1,"mode":"both","health_tagged":false,"name":{"en":"Pet groomer","es":"Peluquería de mascotas"},"description":{"en":"Baths, full grooms and nail trims, booked or walk-in, with a line per groomer and an \"Anyone available\" option.","es":"Baños, cortes completos y corte de uñas, con cita o sin cita, con una fila por peluquero y la opción \"Cualquiera disponible\"."},"keywords":{"en":["pet groomer","dog grooming","cat grooming","pet salon","nail trim","bath"],"es":["peluquería canina","mascotas","grooming","baño de perro","corte de uñas","gatos"]},"queues":[{"name":{"en":"Grooming","es":"Peluquería"},"prefix":"G","show_eta":true,"services":[{"name":{"en":"Nail trim","es":"Corte de uñas"},"minutes":15},{"name":{"en":"Bath and brush, small dog","es":"Baño y cepillado, perro pequeño"},"minutes":60},{"name":{"en":"Bath and brush, large dog","es":"Baño y cepillado, perro grande"},"minutes":90},{"name":{"en":"Full groom, small dog","es":"Corte completo, perro pequeño"},"minutes":90},{"name":{"en":"Full groom, large dog","es":"Corte completo, perro grande"},"minutes":120},{"name":{"en":"Cat groom","es":"Arreglo de gato"},"minutes":90}]},{"name":{"en":"Grooming drop-offs","es":"Mascotas dejadas para el aseo"},"prefix":"J","show_eta":false,"kind":"jobs","services":[{"name":{"en":"Drop-off","es":"Entrega"},"minutes":10,"bookable":false}]}],"resources":[{"label":{"en":"Grooming table 1","es":"Mesa de peluquería 1"},"kind":"table"},{"label":{"en":"Grooming table 2","es":"Mesa de peluquería 2"},"kind":"table"}],"providers":{"noun":{"en":"groomer","es":"peluquero"},"default_count":2,"pool":true},"form":{"name":{"en":"About your pet","es":"Sobre tu mascota"},"fields":[{"key":"pet_name","type":"short_text","label":{"en":"Pet's name","es":"Nombre de tu mascota"},"sensitivity":"normal"},{"key":"breed","type":"short_text","label":{"en":"Breed or type","es":"Raza o tipo"},"sensitivity":"normal"},{"key":"handling","type":"short_text","label":{"en":"Anything we should know?","es":"¿Algo que debamos saber?"},"help":{"en":"For example \"nervous with dryers\" or \"matted behind the ears\".","es":"Por ejemplo \"se pone nervioso con el secador\" o \"nudos detrás de las orejas\"."},"sensitivity":"normal"}]},"booking":{"slot_minutes":30,"buffer_after_minutes":15,"min_notice_minutes":120,"max_days_ahead":60}}$catalog$::jsonb, 1, 'both', false);

-- redefines api.apply_industry_template from 20261211142359_status_label_catalog.sql
CREATE OR REPLACE FUNCTION api.apply_industry_template(p_location_id uuid, p_template_key text, p_idempotency_key uuid, p_providers text[] DEFAULT NULL::text[], p_pool boolean DEFAULT false)
 RETURNS api.template_result
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  loc app.locations;
  tpl jsonb;
  v_version int;
  claim record;
  q jsonb;
  s jsonb;
  r jsonb;
  v_queue app.queues;
  v_pool app.queues;
  v_lines uuid[] := '{}';
  v_line uuid;
  v_name text;
  v_services jsonb;
  v_form app.forms;
  v_form_name text;
  v_mode text;
  v_service uuid;
  v_created boolean;
  result api.template_result;
begin
  select * into loc from app.locations l where l.id = p_location_id;
  if not found or not private.has_role(loc.org_id, loc.id, 'staff') then
    raise exception 'not_found';
  end if;
  if not private.has_role(loc.org_id, loc.id, 'admin') then
    raise exception 'permission_denied' using errcode = '42501';
  end if;
  -- The newest catalog version; the rows created below are copies that later versions never touch.
  select c.payload || jsonb_build_object('health_tagged', c.health_tagged), c.version, c.mode
  into tpl, v_version, v_mode
  from app.template_catalog c
  where c.key = p_template_key order by c.version desc limit 1;
  if tpl is null or p_idempotency_key is null then raise exception 'not_found'; end if;
  -- A template may list its services once at the top level and name them per queue; expand the names
  -- so the rest of the function sees the one shape every catalog entry used before.
  if jsonb_typeof(tpl -> 'services') = 'array' then
    tpl := jsonb_set(tpl, '{queues}', (
      select coalesce(jsonb_agg(jsonb_set(qq.v, '{services}', (
        select coalesce(jsonb_agg(case when jsonb_typeof(e.v) = 'string'
          then coalesce((select d.v from jsonb_array_elements(tpl -> 'services') d(v)
                         where private.catalog_text(d.v -> 'name') = private.catalog_text(e.v)),
                        jsonb_build_object('name', e.v, 'minutes', 10))
          else e.v end order by e.n), '[]')
        from jsonb_array_elements(qq.v -> 'services') with ordinality e(v, n)))
        order by qq.n), '[]')
      from jsonb_array_elements(tpl -> 'queues') with ordinality qq(v, n)));
  end if;
  -- Providers: 1 to 20 distinct names of 1 to 80 characters (the owner names each personal line).
  if p_providers is not null and (
       cardinality(p_providers) not between 1 and 20
       or exists (select 1 from unnest(p_providers) n where n is null or length(btrim(n)) not between 1 and 80)
       or (select count(distinct lower(btrim(n))) from unnest(p_providers) n) <> cardinality(p_providers)) then
    raise exception 'invalid_input' using detail = 'providers';
  end if;

  select * into claim from private.claim_idempotent(loc.org_id, 'apply_industry_template', p_idempotency_key);
  if claim.replay then
    if claim.response ->> 'template_key' is distinct from p_template_key then
      raise exception 'invalid_input'; -- the key was used for a different template
    end if;
    return jsonb_populate_record(null::api.template_result, claim.response);
  end if;
  if exists (select 1 from app.visits v
             where v.location_id = loc.id and v.service_day = private.service_day(loc.id)) then
    raise exception 'invalid_input' using detail = 'location_has_visits';
  end if;

  result := row(p_template_key, 0, 0, 0);
  if (tpl ->> 'health_tagged')::boolean then
    -- The tag covers the whole organization, so it needs an org-wide admin, not one scoped to a place.
    if not private.has_role(loc.org_id, null, 'admin') then
      raise exception 'permission_denied' using errcode = '42501';
    end if;
    update app.locations set display_names_enabled = false where org_id = loc.org_id and display_names_enabled;
    update app.organizations set health_tagged = true where id = loc.org_id;
  end if;

  -- A template's default words for visit states (#273) go on a location that has none of its own;
  -- an owner's labels are never replaced, and other locations are not touched.
  if tpl ? 'status_labels' and loc.status_labels = '{}'::jsonb then
    update app.locations set status_labels = tpl -> 'status_labels' where id = loc.id;
  end if;

  if p_providers is null then
    for q in select * from jsonb_array_elements(tpl -> 'queues') loop
      -- Applying again, or after hand-made setup, never duplicates a queue of the same name.
      v_name := private.catalog_text(q -> 'name');
      select * into v_queue from app.queues x
      where x.location_id = loc.id and x.archived_at is null and x.name = v_name;
      if not found then
        -- A template queue may be a drop-off and pickup line ("kind": "jobs", #274).
        insert into app.queues (org_id, location_id, name, kind, ticket_prefix, show_eta,
                                party_size_enabled, party_size_min, party_size_max,
                                origin_template, origin_version)
        values (loc.org_id, loc.id, v_name, case when q ->> 'kind' = 'jobs' then 'jobs' else 'general' end,
                q ->> 'prefix', (q ->> 'show_eta')::boolean,
                q ? 'party_max', coalesce((q ->> 'party_min')::int, 1), coalesce((q ->> 'party_max')::int, 1),
                p_template_key, v_version)
        returning * into v_queue;
        result.queues_created := result.queues_created + 1;
      end if;
      v_lines := v_lines || v_queue.id;
      for s in select * from jsonb_array_elements(q -> 'services') loop
        select ts.o_service_id, ts.o_created into v_service, v_created
        from private.template_service(loc, s, tpl, v_mode) ts;
        if v_created then
          result.services_created := result.services_created + 1;
        end if;
        insert into app.queue_services (org_id, location_id, queue_id, service_id, sort_order)
        values (loc.org_id, loc.id, v_queue.id, v_service,
                (select coalesce(max(x.sort_order) + 1, 0) from app.queue_services x where x.queue_id = v_queue.id))
        on conflict do nothing;
      end loop;
    end loop;
  else
    -- One personal line per provider, plus the optional pool; every line offers all the template's
    -- services (first occurrence of each name) and takes its ETA and party settings from the first queue.
    q := tpl -> 'queues' -> 0;
    select coalesce(jsonb_agg(x.s order by x.ord), '[]') into v_services
    from (select distinct on (private.catalog_text(e.s -> 'name')) e.s, e.ord
          from (select sv.s, qi.n * 1000 + sv.n as ord
                from jsonb_array_elements(tpl -> 'queues') with ordinality qi(qq, n),
                     jsonb_array_elements(qi.qq -> 'services') with ordinality sv(s, n)) e
          order by private.catalog_text(e.s -> 'name'), e.ord) x;
    if p_pool then
      select * into v_pool from app.queues x
      where x.location_id = loc.id and x.archived_at is null and x.kind = 'pool' order by x.created_at limit 1;
      if not found then
        v_name := 'Anyone available';
        if exists (select 1 from app.queues x where x.location_id = loc.id and x.archived_at is null and x.name = v_name) then
          raise exception 'invalid_input' using detail = 'pool_name_taken';
        end if;
        insert into app.queues (org_id, location_id, name, kind, ticket_prefix, show_eta,
                                party_size_enabled, party_size_min, party_size_max, origin_template, origin_version)
        values (loc.org_id, loc.id, v_name, 'pool', private.free_queue_prefix(loc.id),
                coalesce((q ->> 'show_eta')::boolean, true), q ? 'party_max',
                coalesce((q ->> 'party_min')::int, 1), coalesce((q ->> 'party_max')::int, 1), p_template_key, v_version)
        returning * into v_pool;
        result.queues_created := result.queues_created + 1;
      end if;
      v_lines := v_lines || v_pool.id;
    end if;
    foreach v_name in array p_providers loop
      v_name := btrim(v_name);
      select * into v_queue from app.queues x
      where x.location_id = loc.id and x.archived_at is null and x.name = v_name;
      if not found then
        insert into app.queues (org_id, location_id, name, kind, pulls_from, ticket_prefix, show_eta,
                                party_size_enabled, party_size_min, party_size_max, origin_template, origin_version)
        values (loc.org_id, loc.id, v_name, 'provider', v_pool.id, private.free_queue_prefix(loc.id),
                coalesce((q ->> 'show_eta')::boolean, true), q ? 'party_max',
                coalesce((q ->> 'party_min')::int, 1), coalesce((q ->> 'party_max')::int, 1), p_template_key, v_version)
        returning * into v_queue;
        result.queues_created := result.queues_created + 1;
      elsif v_queue.kind = 'provider' and v_queue.pulls_from is null and v_pool.id is not null then
        -- Re-applying with the pool turned on connects the existing personal lines to it.
        update app.queues set pulls_from = v_pool.id where id = v_queue.id;
      end if;
      v_lines := v_lines || v_queue.id;
    end loop;
    foreach v_line in array v_lines loop
      for s in select * from jsonb_array_elements(v_services) loop
        select ts.o_service_id, ts.o_created into v_service, v_created
        from private.template_service(loc, s, tpl, v_mode) ts;
        if v_created then
          result.services_created := result.services_created + 1;
        end if;
        insert into app.queue_services (org_id, location_id, queue_id, service_id, sort_order)
        values (loc.org_id, loc.id, v_line, v_service,
                (select coalesce(max(x.sort_order) + 1, 0) from app.queue_services x where x.queue_id = v_line))
        on conflict do nothing;
      end loop;
    end loop;
  end if;

  for r in select * from jsonb_array_elements(tpl -> 'resources') loop
    if not exists (select 1 from app.counters x
                   where x.location_id = loc.id and x.archived_at is null and x.label = private.catalog_text(r -> 'label')) then
      insert into app.counters (org_id, location_id, label, kind, seats)
      values (loc.org_id, loc.id, private.catalog_text(r -> 'label'), (r ->> 'kind')::app.resource_kind, (r ->> 'seats')::int);
      result.counters_created := result.counters_created + 1;
    end if;
  end loop;

  -- The template's form: one library copy, attached to every line in this one action. Applying again
  -- reuses the copy of the same name. A full library (3 forms), or an agreement before the business has
  -- a privacy contact, leaves the setup without the form (or with it as a draft) rather than failing it.
  if jsonb_typeof(tpl -> 'form') = 'object' then
    v_form_name := left(btrim(private.catalog_text(tpl -> 'form' -> 'name')), 80);
    select * into v_form from app.forms f
    where f.location_id = loc.id and not f.is_queue_default and f.name = v_form_name;
    if not found then
      begin
        perform private.validate_form_fields(private.catalog_form_fields(tpl -> 'form' -> 'fields'));
        insert into app.forms (org_id, location_id, name, origin_template, origin_version)
        values (loc.org_id, loc.id, v_form_name, p_template_key, v_version)
        returning * into v_form;
        insert into app.form_versions (org_id, location_id, form_id, version, fields)
        values (loc.org_id, loc.id, v_form.id, 1, private.catalog_form_fields(tpl -> 'form' -> 'fields'));
      exception when raise_exception then
        v_form := null;
      end;
      if v_form.id is not null then
        begin
          update app.form_versions set published_at = now() where form_id = v_form.id and published_at is null;
          update app.forms set status = 'published' where id = v_form.id;
          v_form.status := 'published';
        exception when raise_exception then
          null; -- stays a draft until the owner records a privacy contact and publishes it
        end;
      end if;
    end if;
    if v_form.status = 'published' then
      insert into app.form_targets (org_id, location_id, form_id, queue_id, channel)
      select loc.org_id, loc.id, v_form.id, l, 'any' from unnest(v_lines) l
      on conflict (queue_id, channel) where queue_id is not null do nothing;
    end if;
  end if;

  perform private.save_idempotent('apply_industry_template', p_idempotency_key, to_jsonb(result));
  return result;
end $function$;
notify pgrst, 'reload schema';
