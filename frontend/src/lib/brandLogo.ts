// Símbolos guardados em public/brands. Só identificam a marca do veículo do cliente.
// A marca é texto livre: a chave compara sem acentos, espaços nem hífenes, e aceita a marca seguida do modelo.
const BRANDS: Array<[string[], string, string]> = [
  [["mercedes", "mercedesbenz", "mercedesamg", "benz"], "mercedes", "Mercedes-Benz"],
  [["astonmartin"], "astonmartin", "Aston Martin"],
  [["audi"], "audi", "Audi"],
  [["bentley"], "bentley", "Bentley"],
  [["bmw"], "bmw", "BMW"],
  [["bugatti"], "bugatti", "Bugatti"],
  [["chevrolet"], "chevrolet", "Chevrolet"],
  [["chrysler"], "chrysler", "Chrysler"],
  [["citroen"], "citroen", "Citroën"],
  [["dacia"], "dacia", "Dacia"],
  [["ferrari"], "ferrari", "Ferrari"],
  [["fiat"], "fiat", "Fiat"],
  [["ford"], "ford", "Ford"],
  [["honda"], "honda", "Honda"],
  [["hyundai"], "hyundai", "Hyundai"],
  [["infiniti"], "infiniti", "Infiniti"],
  [["jeep"], "jeep", "Jeep"],
  [["kia"], "kia", "Kia"],
  [["lamborghini"], "lamborghini", "Lamborghini"],
  [["maserati"], "maserati", "Maserati"],
  [["mazda"], "mazda", "Mazda"],
  [["mclaren"], "mclaren", "McLaren"],
  [["mg"], "mg", "MG"],
  [["mini"], "mini", "MINI"],
  [["mitsubishi"], "mitsubishi", "Mitsubishi"],
  [["nissan"], "nissan", "Nissan"],
  [["opel"], "opel", "Opel"],
  [["peugeot"], "peugeot", "Peugeot"],
  [["polestar"], "polestar", "Polestar"],
  [["porsche"], "porsche", "Porsche"],
  [["ram"], "ram", "RAM"],
  [["renault"], "renault", "Renault"],
  [["rollsroyce"], "rollsroyce", "Rolls-Royce"],
  [["seat"], "seat", "SEAT"],
  [["skoda"], "skoda", "Škoda"],
  [["smart"], "smart", "smart"],
  [["subaru"], "subaru", "Subaru"],
  [["suzuki"], "suzuki", "Suzuki"],
  [["tesla"], "tesla", "Tesla"],
  [["toyota"], "toyota", "Toyota"],
  [["volkswagen", "vw"], "volkswagen", "Volkswagen"],
  [["volvo"], "volvo", "Volvo"],
];

export interface BrandLogo {
  url: string | null;
  name: string;
  initial: string;
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function resolveBrandLogo(brand: string): BrandLogo {
  const key = normalize(brand);
  const match = BRANDS.find(([aliases]) => aliases.includes(key));
  const shown = brand.trim();

  if (match) return { url: `/brands/${match[1]}.svg`, name: match[2], initial: match[2].charAt(0).toUpperCase() };
  // Marca sem símbolo guardado: mostra a inicial em vez de um logótipo errado.
  return { url: null, name: shown, initial: (shown.charAt(0) || "?").toUpperCase() };
}
