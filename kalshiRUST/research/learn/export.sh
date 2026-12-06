#!/bin/bash
# Forced command for Hermes's SSH key. Everything runs as the unprivileged hermes user: see /home/hermes/bin/hermes-dispatch.
exec sudo -n -u hermes /home/hermes/bin/hermes-dispatch "${SSH_ORIGINAL_COMMAND:-export}"
