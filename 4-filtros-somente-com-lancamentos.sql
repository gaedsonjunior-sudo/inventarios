-- Inventarios - filtros mostrando somente quem tem lancamento
-- Onde rodar: Supabase do Inventarios > SQL Editor > New query,
-- colar este arquivo inteiro e clicar em Run. Roda uma vez so.
-- Nao precisa reimportar a base nem republicar o site.
--
-- Problema: os filtros listavam todas as regionais e lojas ja
-- cadastradas, mesmo sem nenhum lancamento delas (residuo da base
-- antiga, de antes de ficar somente a Regional 7). A limpeza da
-- importacao so apagava os lancamentos, nunca os cadastros de apoio.
--
-- Este arquivo faz quatro coisas, numa transacao so:
-- 1) api_meta passa a listar nos filtros somente regionais, lojas e
--    departamentos que tem lancamento na base atual;
-- 2) apaga agora os cadastros orfaos (sem lancamento): produtos,
--    lojas, departamentos e regionais das outras regionais;
-- 3) a limpeza da importacao com "Substituir base inteira" passa a
--    limpar tambem os cadastros de apoio, que sao recriados sozinhos
--    na importacao. tipos_documento e import_batches nao sao apagados.
-- 4) cria a funcao do modo complementar, que apaga somente os
--    dias do arquivo para reimportar o dia sem duplicar.
-- Fora os cadastros orfaos do item 2, nenhum lancamento e
-- apagado ou alterado por este arquivo.

begin;

-- ------------------------------------------------------------------
-- 1) Filtros somente com quem tem lancamento
-- ------------------------------------------------------------------
create or replace function api_meta()
returns json
language plpgsql
stable
set statement_timeout = '30s'
as $$
declare
  v json;
  v_atualizado timestamptz;
begin
  select max(created_at) into v_atualizado from import_batches;

  select json_build_object(
    'regionais', (
      select coalesce(json_agg(nome order by nome), '[]'::json)
      from regionais r
      where exists (select 1 from lancamentos l where l.regional_id = r.id)
    ),
    'lojas', (
      select coalesce(json_agg(json_build_object('nome', j.nome, 'regional', r.nome) order by j.nome), '[]'::json)
      from lojas j
      join regionais r on r.id = j.regional_id
      where exists (select 1 from lancamentos l where l.loja_id = j.id)
        and j.nome !~* '^43[^a-z]*assis' and lower(j.nome) <> 'assis'
    ),
    'deptos', (
      select coalesce(json_agg(nome order by nome), '[]'::json)
      from departamentos d
      where exists (select 1 from lancamentos l where l.departamento_id = d.id)
    ),
    'meses', (
      select coalesce(json_agg(m order by ord), '[]'::json)
      from (
        select distinct mes as m,
          case mes
            when 'jan' then 1 when 'fev' then 2 when 'mar' then 3 when 'abr' then 4
            when 'mai' then 5 when 'jun' then 6 when 'jul' then 7 when 'ago' then 8
            when 'set' then 9 when 'out' then 10 when 'nov' then 11 when 'dez' then 12
            else 99 end as ord
        from lancamentos where mes is not null and mes <> ''
      ) x
    ),
    'data_min', (select min(data)::text from lancamentos),
    'data_max', (select max(data)::text from lancamentos),
    'total', (select count(*) from lancamentos),
    'atualizado_em', coalesce(v_atualizado, (select max(data)::timestamptz from lancamentos))
  ) into v;
  return v;
end;
$$;

grant execute on function api_meta() to anon, authenticated;

-- ------------------------------------------------------------------
-- 2) Apagar os cadastros orfaos da base antiga
-- ------------------------------------------------------------------
delete from produtos p
where not exists (select 1 from lancamentos l where l.produto_id = p.id);

delete from lojas j
where not exists (select 1 from lancamentos l where l.loja_id = j.id);

delete from departamentos d
where not exists (select 1 from lancamentos l where l.departamento_id = d.id)
  and not exists (select 1 from produtos p where p.departamento_id = d.id);

delete from regionais r
where not exists (select 1 from lancamentos l where l.regional_id = r.id)
  and not exists (select 1 from lojas j where j.regional_id = r.id);

-- ------------------------------------------------------------------
-- 3) Limpeza da importacao passa a limpar tambem os cadastros
-- ------------------------------------------------------------------
create or replace function admin_clear_lancamentos()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Não autenticado';
  end if;
  truncate table lancamentos, produtos, lojas, departamentos, regionais
    restart identity cascade;
end;
$$;

revoke all on function admin_clear_lancamentos() from public;
grant execute on function admin_clear_lancamentos() to authenticated;


-- ------------------------------------------------------------------
-- 4) Complementar: apagar somente os dias que vierem no arquivo
-- A importacao sem "Substituir base inteira" chama esta funcao com
-- as datas do arquivo, apaga os lancamentos desses dias e importa
-- o arquivo. Os demais dias ficam. Reimportar o mesmo dia nao duplica.
-- ------------------------------------------------------------------
create or replace function admin_delete_lancamentos_datas(p_datas date[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_qtd integer;
begin
  if auth.uid() is null then
    raise exception 'Não autenticado';
  end if;
  delete from lancamentos where data = any(p_datas);
  get diagnostics v_qtd = row_count;
  return v_qtd;
end;
$$;

revoke all on function admin_delete_lancamentos_datas(date[]) from public;
grant execute on function admin_delete_lancamentos_datas(date[]) to authenticated;

commit;

-- ------------------------------------------------------------------
-- Conferencia (resultado que aparece no SQL Editor)
-- Esperado: 1 regional (Regional 7 - Lins), 8 lojas no filtro
-- (39, 41, 42, 46, 47, 49, 50 e 79; a 43 - Assis nao faz mais
-- parte da regional e fica fora) e o total de
-- lancamentos igual ao de antes.
-- Depois e so atualizar a pagina do painel (Ctrl+F5) e abrir Filtros.
-- ------------------------------------------------------------------
select
  (select count(*) from regionais) as regionais,
  (select string_agg(nome, ', ' order by nome) from regionais) as lista_regionais,
  (select count(*) from lojas j
     where exists (select 1 from lancamentos l where l.loja_id = j.id)
       and j.nome !~* '^43[^a-z]*assis' and lower(j.nome) <> 'assis') as lojas_no_filtro,
  (select string_agg(nome, ', ' order by nome) from lojas j
     where exists (select 1 from lancamentos l where l.loja_id = j.id)
       and j.nome !~* '^43[^a-z]*assis' and lower(j.nome) <> 'assis') as lista_lojas_filtro,
  (select count(*) from lancamentos) as lancamentos;
