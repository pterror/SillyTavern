# Installing and updating

- `start.sh` and `Start.bat` keep their names and keep working from a plain checkout: upstream's install guides and
  third-party installers (SillyTavern Launcher, Pinokio, StabilityMatrix) call them.
- Our own formats change by hard cutover while the app has no users: no code converts or reads an earlier format of
  ours, and a store opens without checking its format. The developer's own data is converted by a throwaway script
  kept outside the repo. Importing upstream SillyTavern's data is an import, not a migration, and stays.
