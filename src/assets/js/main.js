document.documentElement.classList.add('js');

const toggle = document.querySelector('.nav-toggle');
const menu = document.getElementById('menu');
const setMenu = (open) => {
  menu.classList.toggle('open', open);
  toggle.setAttribute('aria-expanded', String(open));
};
toggle?.addEventListener('click', () => setMenu(!menu.classList.contains('open')));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu.classList.contains('open')) {
    setMenu(false);
    toggle.focus();
  }
});

const preset = new URLSearchParams(location.search).get('config');
const configuration = document.getElementById('configuration');
if (preset && configuration && [...configuration.options].some((o) => o.value === preset)) {
  configuration.value = preset;
}

function errorMessage(field) {
  if (field.hasAttribute('data-required-group')) {
    const checked = field.form.querySelector(`input[name="${field.name}"]:checked`);
    return checked ? '' : 'Choisissez au moins un usage.';
  }
  const value = field.value.trim();
  if (field.required && (field.type === 'checkbox' ? !field.checked : !value)) {
    return field.type === 'checkbox' ? 'Veuillez cocher cette case.' : 'Ce champ est obligatoire.';
  }
  if (field.type === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    return 'Saisissez une adresse e-mail valide, par exemple nom@entreprise.fr.';
  }
  if (field.type === 'tel' && value && !/^\+?[\d\s().-]{8,}$/.test(value)) {
    return 'Saisissez un numéro de téléphone valide.';
  }
  return '';
}

function showError(field, message) {
  const container = field.closest('.field');
  const id = `erreur-${field.name}`;
  container.querySelector('.error')?.remove();
  field.toggleAttribute('aria-invalid', Boolean(message));
  field.removeAttribute('aria-describedby');
  if (!message) return;
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-describedby', id);
  const error = document.createElement('span');
  error.className = 'error';
  error.id = id;
  error.textContent = message;
  container.append(error);
}

const validatable = (form) =>
  [...form.querySelectorAll('[required], [data-required-group], input[type="email"], input[type="tel"]')];

for (const form of document.querySelectorAll('form[data-form]')) {
  form.noValidate = true;
  const status = form.querySelector('.form-status');
  const button = form.querySelector('[type="submit"]');
  const report = (type, text) => {
    status.className = `form-status ${type}`;
    status.textContent = text;
  };

  form.addEventListener('change', (event) => {
    const field = event.target.name === 'usage' ? form.querySelector('[data-required-group]') : event.target;
    if (validatable(form).includes(field) && field.closest('.field').querySelector('.error')) {
      showError(field, errorMessage(field));
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const invalid = validatable(form).filter((field) => {
      const message = errorMessage(field);
      showError(field, message);
      return message;
    });
    if (invalid.length) {
      report('failure', `${invalid.length} champ(s) à corriger.`);
      invalid[0].focus();
      return;
    }
    button.disabled = true;
    report('', '');
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams(new FormData(form)),
      });
      const result = await response.json();
      report(response.ok ? 'success' : 'failure', result.message);
      if (response.ok) form.reset();
    } catch {
      report('failure', 'L’envoi a échoué. Vérifiez votre connexion ou contactez-nous par e-mail ou téléphone.');
    } finally {
      button.disabled = false;
    }
  });
}
