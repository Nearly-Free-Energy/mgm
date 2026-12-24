-- Run once by supabase/postgres after its own set-up on a new data volume
-- (its migrate.sh runs /etc/postgresql.schema.sql), as the Supabase CLI does
-- with a file of the same name. It gives the roles the image creates the
-- password docker-compose.yml connects with (POSTGRES_PASSWORD), the stack's
-- well-known local value: this stack is for one machine only.
\set pgpass `echo "$POSTGRES_PASSWORD"`

ALTER USER postgres WITH PASSWORD :'pgpass';
ALTER USER authenticator WITH PASSWORD :'pgpass';
ALTER USER supabase_auth_admin WITH PASSWORD :'pgpass';
ALTER USER supabase_storage_admin WITH PASSWORD :'pgpass';
