#!/bin/sh
# Mac: double-click to update Retirement Planner (backs up your data first).
cd "$(dirname "$0")" && sh ./update.sh
printf '\nPress Return to close. '
read -r _
