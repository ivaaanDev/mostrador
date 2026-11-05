# Supabase (proyecto del cliente)

El proyecto vive en la cuenta del cliente. A&I entra como miembro del equipo de ese proyecto.

## Primera vez

1. El cliente crea su cuenta en supabase.com y un proyecto (región más cercana: `us-east` o `us-west`).
2. Invita a A&I al equipo del proyecto.
3. En **Authentication → Sign In / Providers**: desactiva **Allow new users to sign up**. Las cuentas las crea el dueño (o A&I) por invitación.
4. En **Authentication → Emails → SMTP**: configura un SMTP propio (Resend, Amazon SES, Postmark…). El correo de prueba de Supabase solo llega a miembros del equipo y manda unos cuantos correos por hora: sin esto no funcionan las invitaciones ni "Olvidé mi contraseña".
5. Aplica las migraciones:

```bash
npx supabase init          # solo la primera vez; conserva la carpeta migrations
npx supabase login
npx supabase link --project-ref <ref-del-proyecto>
npx supabase db push
```

6. Copia la URL y la llave **publicable** (Project Settings → API) a `apps/monitor/.env.local`.

## Reglas

- Nunca uses la llave secreta (`service_role`) en la caja ni en el monitor. Se puede extraer de cualquier app instalada.
- Toda tabla nueva lleva `store_id` y RLS con `public.is_store_member(store_id)`.
- Las migraciones publicadas no se editan: se agrega una nueva.
- Plan gratis: 500 MB, sin respaldos automáticos y el proyecto se pausa tras 1 semana sin actividad. La sincronización diaria de la caja lo mantiene activo; los respaldos de la nube son responsabilidad nuestra (ver `docs/DECISIONES.md`, ADR-006).
