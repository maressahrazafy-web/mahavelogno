-- Export de la structure de la base pour tools/gen_prisma_schema.py
-- Utilisation (dans le dossier backend) :
--   psql -d mahavelogno -At -F "	" -f tools/export_meta.sql
-- produit tools/meta_cols.tsv, tools/meta_cons.tsv, tools/meta_enums.tsv, puis :
--   python tools/gen_prisma_schema.py tools prisma/schema.prisma
--   npx prisma generate
\o tools/meta_cols.tsv
select c.relname, a.attname, format_type(a.atttypid, a.atttypmod), t.typname, t.typtype, a.attnotnull, pg_get_expr(d.adbin, d.adrelid), a.attidentity, a.attgenerated, a.attnum, et.typname
from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace join pg_type t on t.oid=a.atttypid
left join pg_type et on et.oid = t.typelem and t.typcategory='A'
left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
where n.nspname='public' and c.relkind in ('r','p') and not c.relispartition and a.attnum>0 and not a.attisdropped order by 1, a.attnum;
\o tools/meta_cons.tsv
select c.relname, co.conname, co.contype, (select string_agg(a.attname, ',' order by k.ord) from unnest(co.conkey) with ordinality k(n,ord) join pg_attribute a on a.attrelid=c.oid and a.attnum=k.n), fc.relname, co.confdeltype
from pg_constraint co join pg_class c on c.oid=co.conrelid join pg_namespace n on n.oid=c.relnamespace left join pg_class fc on fc.oid=co.confrelid
where n.nspname='public' and co.contype in ('p','u','f') and not c.relispartition order by 1,2;
\o tools/meta_enums.tsv
select t.typname, e.enumlabel from pg_type t join pg_enum e on e.enumtypid=t.oid join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' order by t.typname, e.enumsortorder;
\o
