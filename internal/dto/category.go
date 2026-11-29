package dto

type CategoryDto struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Slug        string `json:"slug"`
	ID          uint   `path:"id" json:"id"`
}
