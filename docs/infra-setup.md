# Infrastructure setup (one-time steps)

Deploy key (run on the bot VPS as the deploy user):
    ssh-keygen -t ed25519 -f ~/deploy_key -N "" -C github-deploy
    cat ~/deploy_key.pub >> ~/.ssh/authorized_keys
    cat ~/deploy_key        # paste as LIGHTSAIL_SSH_KEY, then: shred -u ~/deploy_key
GitHub, Settings > Secrets and variables > Actions: LIGHTSAIL_HOST, LIGHTSAIL_USER, LIGHTSAIL_SSH_KEY.
The deploy also copies kalshiRUST/research/ to /opt/kalshirust/research (previous copy saved in backups/).

Heartbeat (each box): root-only /etc/vitaegis-heartbeat.env with SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, then a cron line
calling scripts/infra-heartbeat.sh <component> <host> ok. Status shows in the infra_status view.

Hermes analog refresh: SUPABASE_DB_URL for the read-only role hermes_ro (select only, 30 s statement timeout).
